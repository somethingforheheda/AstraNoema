// Auto-generated from web/editor-structure.ts by ops/web-build.ts. Do not edit directly.
import {commandQuery} from './editor-commands.js'
import {S, copyAccess, change, changeSinglePage, title, pageURL, canEditStructure, canArrangeDatabase, viewOwner, afterPageSave, editablePageTarget} from './state.js'
import {newPage, block, blockTrees, normalizeColumnGroups, ancestors, trashed, blockSubtreeEnd, extractTrees, duplicateTrees, newView, createDB, col, layouts, sourceBlock, sameBlockSlot, dayKey, uid, clone, safeURL} from './model.js'
import {$$, div, span, append, icon, input, label, item, line, note, pop, submenu, closeFlyout, pos, modal, modalHead, closeModal, promptText, copyText, toast, L, pref, preferences, stop, prettyTime, dismiss} from './ui.js'
import {clearSlot, inheritSlot, slotOf, MAX_LEVELS, nestedSlots, levelOf, removeLevel} from './page-layout.js'
import {plain, colorList, editorMark, restoreEditorMark} from './rich.js'
import {widgetSettings} from './page-widgets.js'
import {simpleData} from './simple.js'
import {canArrangeBlocks, canDetachColumns, canEditBlockTree, canRemoveBlockTree, requiresOriginal, changeBlockAttributes, isPatchableParagraphType, canPatchParagraph, paragraphNodes, moveParagraphNodes} from './blocks.js'
import {pickBlockMedia, insertMedia} from './media.js'
import {touchMove, markEdge} from './motion.js'
const isElement = (v) => v instanceof HTMLElement;
const isChartKind = (v) => v === "bar" || v === "column" || v === "line" || v === "donut";
function blockColumnGroup(b) {
  return typeof b?.columns === "string" && b.columns ? b.columns : void 0;
}
const chartTypeNames = {
  bar: ["\u6761\u5F62\u56FE", "Horizontal bar"],
  column: ["\u67F1\u72B6\u56FE", "Vertical bar"],
  line: ["\u6298\u7EBF\u56FE", "Line chart"],
  donut: ["\u73AF\u5F62\u56FE", "Donut chart"]
};
const chartTerms = {
  bar: ["\u6761\u5F62\u56FE", "\u957F\u6761\u56FE", "\u6A2A\u6761\u56FE", "tiaoxingtu", "changtiaotu", "hengtiaotu", "barchart", "horizontalbar"],
  column: ["\u67F1\u72B6\u56FE", "zhuzhuangtu", "zzt", "columnchart", "verticalbar"],
  line: ["\u6298\u7EBF\u56FE", "\u66F2\u7EBF\u56FE", "zhexiantu", "quxiantu", "zxt", "linechart"],
  donut: ["\u73AF\u5F62\u56FE", "\u997C\u56FE", "\u5706\u997C\u56FE", "huanxingtu", "bingtu", "yuanbingtu", "hxt", "donutchart", "piechart"]
};
function chartTypeForQuery(q = "") {
  const raw = String(q || "").normalize("NFKC").toLowerCase().trim();
  const s = commandQuery(raw);
  if (s.length >= 2 && !"chart".startsWith(s)) {
    for (const kind of Object.keys(chartTerms)) {
      if (chartTerms[kind].some((term) => term.startsWith(s))) return kind;
    }
  }
  if (s.includes("\u6298\u7EBF") || s.includes("\u66F2\u7EBF") || /\bline\b/.test(raw)) return "line";
  if (s.includes("\u73AF\u5F62") || s.includes("\u997C") || /\b(donut|pie)\b/.test(raw)) return "donut";
  if (s.includes("\u6761\u5F62") || s.includes("\u6A2A") || /\bbar\b/.test(raw)) return "bar";
  return "column";
}
function chartCategoryColumn() {
  return col("select", L("\u5206\u7C7B", "Category"), void 0, {
    options: [
      { name: L("\u5206\u7C7B A", "Category A"), color: "blue" },
      { name: L("\u5206\u7C7B B", "Category B"), color: "green" },
      { name: L("\u5206\u7C7B C", "Category C"), color: "orange" }
    ]
  });
}
function configureView(db, layout, name, opts = {}) {
  const layoutName = Object.hasOwn(layouts, layout) ? layouts[layout] : void 0;
  const v = newView(layout, name || (layoutName ? L(...layoutName) : layout));
  if (["board", "chart"].includes(layout)) {
    let group = db.columns.find((c) => c.type === "status") || db.columns.find((c) => ["select", "multi", "check", "relation"].includes(c.type));
    if (!group) {
      const created = layout === "chart" ? chartCategoryColumn() : col("status", L("\u72B6\u6001", "Status"));
      group = created;
      db.columns.push(created);
    }
    v.group = group.id;
    if (layout === "board") v.hidden = [group.id];
  }
  if (layout === "chart") {
    v.chart = isChartKind(opts?.chart) ? opts.chart : "column";
    const measure = db.columns.find((c) => ["number", "formula", "rollup"].includes(c.type));
    if (measure) v.chartValue = measure.id;
  }
  if (["calendar", "timeline"].includes(layout)) {
    let date = db.columns.find((c) => c.type === "date");
    if (!date) {
      const created = col("date", L("\u65E5\u671F", "Date"));
      date = created;
      db.columns.push(created);
    }
    v.date = date.id;
  }
  return v;
}
function databaseCommand(type) {
  return type === "database" || Object.hasOwn(layouts, type) && type !== "table";
}
function structureCommand(type) {
  return databaseCommand(type) || ["linked", "link", "page"].includes(type);
}
function columnPlacement(blocks, b, index = blocks.indexOf(b)) {
  if (index < 0 || blocks[index] !== b) return null;
  let at = index + 1;
  if (b.columns) {
    while (at < blocks.length && blocks[at].columns === b.columns) at++;
    return { kind: "columns", at };
  }
  while (at < blocks.length && !blocks[at].columns && (blocks[at].depth || 0) > 0) at++;
  if (b.depth || at > index + 1) return { kind: "tree", at };
  if (b.type === "toggle" || b.aiSpec || b.agentId) return { kind: "block", at };
  return null;
}
function placeBlocks(blocks, b, items, opts = {}) {
  const index = blocks.indexOf(b);
  if (index < 0 || !items.length) return false;
  const grid = items.length > 1 && items[0].columns && items.every((node) => node.columns === items[0].columns);
  const placement = grid && columnPlacement(blocks, b, index);
  if (placement) {
    if (opts.replace) b.html = "";
    for (const node of items) node.depth = 0;
    blocks.splice(placement.at, 0, ...items);
    opts.onInserted?.();
    return true;
  }
  const depth = b.depth || 0;
  const after = blockSubtreeEnd(blocks, index);
  const replace = opts.replace || !opts.below && b.type === "text" && after === index + 1 && !plain(b.html);
  for (const node of items) {
    node.depth = depth;
    if (b.columns && !node.columns) {
      inheritSlot(node, b);
    }
  }
  if (replace && items[0].type !== "page") items[0].id = b.id;
  blocks.splice(replace ? index : after, replace ? 1 : 0, ...items);
  opts.onInserted?.();
  return true;
}
function createEditorStructure(host) {
  function canInsertAt(p, b, source) {
    return host.blockEditable(p, b) && (!source || b.type === source.type && b.html === source.html);
  }
  function duplicateBlock(p, b) {
    const doc = S.doc;
    if (!doc || !host.blockEditable(p, b) || !canEditBlockTree(p, [b])) return;
    const tree = host.subtree(p, b);
    const start = p.blocks.indexOf(tree[0]), last = start + tree.length - 1;
    const createsExternal = tree.some((x) => x.type === "page" || x.type === "database");
    let copy;
    const added = [];
    const duplicate = () => {
      const copies = duplicateTrees(doc, p, tree, L(" \u526F\u672C", " copy"), copyAccess());
      added.push(...copies);
      copy = copies[0];
      return copy;
    };
    if (tree.length === 1 && host.duplicateLeaf) {
      host.duplicateLeaf(p, b, duplicate);
    } else {
      const contiguous = start >= 0 && tree.every((x, i) => x === p.blocks[start + i]);
      const paint = !createsExternal && contiguous && !tree.some((x) => x.columns) && tree.every(canPatchParagraph) ? paragraphNodes(p, last + 1, 0, added) : void 0;
      if (createsExternal) change(title(p), duplicate, true, p);
      else changeRows(p, paint, duplicate);
    }
    if (copy) host.focusBlock(p, copy);
  }
  function canRelocate(p, blocks) {
    const { doc, team } = S;
    if (!doc || doc.pages[p.id] !== p || trashed(doc, p) || !canDetachColumns(p, blocks)) return false;
    for (const node of blocks) {
      if (node.type === "database" && !node.linked && node.db) {
        if (team) {
          toast(L("\u5185\u5D4C\u6570\u636E\u5E93\u9700\u4FDD\u7559\u5728\u539F\u9875\u9762\u3002\u53EF\u5728\u76EE\u6807\u9875\u9762\u6DFB\u52A0\u5173\u8054\u89C6\u56FE\u3002", "Keep the inline database here and add a linked view on the destination page."));
          return false;
        }
        if (doc.dbs[node.db]?.page !== p.id) return false;
      }
      if (node.type !== "page" || !node.page) continue;
      const child = doc.pages[node.page];
      if (!child || child.parent !== p.id || child.locked || child.trash || team && (team.role(child) < 5 || !team.canEdit(child))) {
        toast(L("\u8BF7\u786E\u8BA4\u5B50\u9875\u9762\u4ECD\u5728\u6B64\u5904\u3001\u672A\u9501\u5B9A\uFF0C\u4E14\u4F60\u6709\u5B8C\u5168\u8BBF\u95EE\u6743\u9650\u3002", "Check that the subpage still belongs here, is unlocked and you have full access."));
        return false;
      }
    }
    return true;
  }
  function moveBlocks(p, roots) {
    const list = roots.filter((b) => host.blockEditable(p, b));
    if (!list.length || list.length !== roots.length || !canEditBlockTree(p, list)) return;
    const run = blockTrees(p.blocks, list);
    if (requiresOriginal(run) || !canRelocate(p, run)) return;
    const ownsView = viewOwner();
    const canMoveTo = (dest, batch) => {
      const doc = S.doc;
      return Boolean(
        dest && doc && doc.pages[dest.id] === dest && !dest.locked && !dest.database && !trashed(doc, dest) && dest.id !== p.id && (!S.team || S.team.canEdit(dest)) && (canEditStructure(dest) || !batch.some((x) => structureCommand(x.type))) && !ancestors(doc, dest.id).some((x) => batch.some((y) => y.type === "page" && y.page === x.id || y.type === "database" && !y.linked && y.db === x.db))
      );
    };
    S.pickPage?.(L("\u79FB\u52A8\u5230", "Move to"), (dest) => {
      if (!ownsView()) return;
      const liveRun = blockTrees(p.blocks, list);
      if (!list.every((b) => host.blockEditable(p, b)) || !canEditBlockTree(p, list) || liveRun.length !== run.length || run.some((node, index) => node !== liveRun[index]) || !canMoveTo(dest, liveRun)) {
        toast(L("\u533A\u5757\u6216\u76EE\u6807\u9875\u9762\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u3002", "The blocks or destination changed. Select them again."));
        return;
      }
      if (requiresOriginal(liveRun) || !canRelocate(p, liveRun)) return;
      S.releaseBlocks?.();
      change(title(dest), () => {
        const doc = S.doc;
        if (!doc) return;
        extractTrees(p, liveRun, dest);
        for (const x of liveRun) {
          if (x.type === "page" && x.page && doc.pages[x.page]?.parent === p.id) doc.pages[x.page].parent = dest.id;
          if (x.type === "database" && !x.linked && x.db) {
            const db = doc.dbs[x.db];
            if (db?.page === p.id) {
              for (const id of [...db.order, ...db.templates]) if (doc.pages[id]?.parent === db.page) doc.pages[id].parent = dest.id;
              db.page = dest.id;
            }
          }
        }
        for (const b of liveRun) dest.blocks.push(b);
        p.updated = Date.now();
      }, true, dest);
      const moved = new Set(liveRun.map((node) => node.id));
      afterPageSave(dest.id, (page) => page.blocks.filter((node) => moved.has(node.id)).length === moved.size, (page) => toast(L("\u5DF2\u79FB\u52A8\u5230\u300C", "Moved to \u201C") + title(page) + L("\u300D", "\u201D"), L("\u6253\u5F00", "Open"), () => S.navigate(page)));
    }, (dest) => canMoveTo(dest, run));
  }
  function moveBlock(p, b) {
    moveBlocks(p, [b]);
  }
  function turnIntoPage(p, b) {
    if (!host.blockEditable(p, b) || !host.richTypes.includes(b.type) || !canEditStructure(p)) return;
    if (S.team && !S.team.canNew(p)) return;
    const run = host.subtree(p, b);
    if (!canEditBlockTree(p, [b]) || requiresOriginal(run) || !canRelocate(p, run)) return;
    const baseDepth = b.depth || 0;
    const child = newPage(plain(b.html).trim(), p.id);
    if (pref.defaultFull) child.full = true;
    if (pref.defaultSmall) child.small = true;
    const nested = run.slice(1);
    change(L("\u8F6C\u6362\u4E3A\u5B50\u9875\u9762", "Turn into page"), () => {
      const doc = S.doc;
      if (!doc) return;
      doc.pages[child.id] = child;
      if (nested.length) {
        child.blocks = nested.map((x) => {
          const copy = { ...x, depth: Math.max(0, (x.depth || 0) - baseDepth - 1) };
          clearSlot(copy);
          if (copy.type === "page" && copy.page && doc.pages[copy.page]?.parent === p.id) doc.pages[copy.page].parent = child.id;
          if (copy.type === "database" && !copy.linked && copy.db && doc.dbs[copy.db]?.page === p.id) {
            const db = doc.dbs[copy.db];
            for (const id of [...db.order, ...db.templates]) if (doc.pages[id]?.parent === db.page) doc.pages[id].parent = child.id;
            db.page = child.id;
          }
          return copy;
        });
      }
      const linkBlock = block("page", "", { page: child.id, depth: baseDepth, ...slotOf(b) });
      p.blocks.splice(p.blocks.indexOf(b), run.length, linkBlock);
      if (!pref.open.includes(p.id)) {
        pref.open.push(p.id);
        preferences();
      }
    }, true, p);
    afterPageSave(child.id, (page) => page.parent === p.id, (page) => toast(L("\u5DF2\u8F6C\u6362\u4E3A\u5B50\u9875\u9762", "Turned into page"), L("\u6253\u5F00", "Open"), () => S.navigate(page, { focus: true })));
  }
  function changeRows(p, paint, apply) {
    if (!paint) return change(title(p), apply, true, p, "", "page");
    let applied = false;
    const mutate = () => {
      apply();
      applied = true;
    };
    if (p.db || p.notionLayout) changeSinglePage(p, mutate);
    else change(title(p), mutate, false, p, "", "page");
    if (applied && S.doc?.pages[p.id] === p) {
      S.releaseBlocks?.();
      if (!paint()) S.render();
    }
  }
  function asType(p, b, type) {
    if (!host.richTypes.includes(type) || b.type === type || !host.blockEditable(p, b)) return;
    turnBlocksType(p, [b], type);
    host.focusBlock(p, b);
  }
  function turnBlocksType(p, items, type) {
    if (!host.richTypes.includes(type)) return;
    const targets = items.filter((b) => host.blockEditable(p, b) && host.richTypes.includes(b.type) && b.type !== type);
    if (!targets.length) return;
    const start = p.blocks.indexOf(targets[0]);
    const contiguous = start >= 0 && targets.every((b, i) => p.blocks[start + i] === b);
    const paint = contiguous && isPatchableParagraphType(type) ? paragraphNodes(p, start, targets.length, targets) : void 0;
    changeRows(p, paint, () => {
      for (const b of targets) {
        b.type = type;
        delete b.closed;
        if (type === "todo") b.checked = false;
        else delete b.checked;
        if (type === "callout") b.emoji = b.emoji || "\u{1F4A1}";
      }
    });
  }
  function bindBlockAction(p, b) {
    const ownsView = viewOwner();
    const snapshot = JSON.stringify(host.subtree(p, b));
    return (apply) => {
      const doc = S.doc, live = doc?.pages[p.id], target = live && host.byId(live, b.id);
      if (!ownsView() || !doc || !live || !target || trashed(doc, live) || !host.blockEditable(live, target) || !host.element(live, target)?.isConnected || JSON.stringify(host.subtree(live, target)) !== snapshot) {
        toast(L("\u533A\u5757\u6216\u6743\u9650\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u3002", "The block or its permissions changed. Select it again."));
        return false;
      }
      apply(live, target);
      return true;
    };
  }
  function typeActions(p, b, act = bindBlockAction(p, b)) {
    return [
      ...host.richTypes.map((type) => {
        const [ic, zh, en] = host.blockTypes[type];
        return item(ic, L(zh, en), () => act((page, block2) => asType(page, block2, type)), b.type === type ? icon("check", 16) : null);
      }),
      ...canEditStructure(p) ? [line(), item("addPage", L("\u5B50\u9875\u9762", "Page"), () => act(turnIntoPage), "\u2318 \u2325 9")] : []
    ];
  }
  function convert(p, b, target, close) {
    pop(target, [label(L("\u8F6C\u6362\u4E3A", "Turn into")), typeActions(p, b)], { width: 228, close });
  }
  function convertBlocks(p, items, target) {
    const rich = items.filter((b) => host.richTypes.includes(b.type));
    if (!rich.length) return;
    const uniform = rich.every((b) => b.type === rich[0].type) ? rich[0].type : "";
    pop(target, [label(L("\u6279\u91CF\u8F6C\u6362\u4E3A", "Turn into")), ...host.richTypes.map((type) => {
      const [ic, zh, en] = host.blockTypes[type];
      return item(ic, L(zh, en), () => turnBlocksType(p, items, type), uniform === type ? icon("check", 16) : null);
    })], { width: 218, above: true, sheet: true });
  }
  function blockMenu(p, b, target, options = {}) {
    const editable = host.blockEditable(p, b);
    const editTree = editable && canEditBlockTree(p, [b]);
    const act = bindBlockAction(p, b);
    const text = plain(b.html || "") || (b.cells || []).flat().map(plain).join(" ");
    const quoted = options.selection;
    const mark = editable && host.richTypes.includes(b.type) && editorMark(host.element(p, b)?.querySelector(".rich") || null);
    const team = S.team?.blockItems(p, b, quoted);
    const kind = host.blockTypes[b.type];
    const presentation = editable && host.richTypes.includes(b.type) ? [
      submenu("refresh", L("\u8F6C\u6362\u4E3A", "Turn into"), () => typeActions(p, b, act)),
      submenu("palette", L("\u533A\u5757\u989C\u8272", "Block color"), () => colorList((c, bg) => act((page, block2) => {
        const applied = changeBlockAttributes(page, [block2], { color: c, bg: !!c && bg });
        if (applied && mark && mark.bid === b.id && p === page && b === block2 && (document.activeElement === target || document.activeElement === document.body))
          restoreEditorMark(mark);
      }), { fg: b.bg ? "" : b.color || "", bg: b.bg ? b.color || "" : "" }), { mobileSheet: true })
    ] : [];
    if (editTree && b.columns && !b.depth && nestedSlots(b).length < MAX_LEVELS - 1) {
      presentation.push(submenu("panel", L("\u5D4C\u5957\u5206\u680F", "Nest columns"), () => [2, 3, 4, 5, 6].map((count) => item("panel", L(count + " \u680F", count + " columns"), () => act((page, block2) => nestColumns(page, block2, count)))), { mobileSheet: true }));
    }
    const docWidth = editable ? host.element(p, b)?.closest(".doc")?.clientWidth ?? 0 : 0;
    const compact = matchMedia("(max-width:680px), (hover:none), (pointer:coarse)").matches || docWidth > 0 && docWidth <= 600;
    const editingActions = [];
    if (editable && compact) {
      editingActions.push(item("plus", L("\u6DFB\u52A0\u5185\u5BB9\u5757", "Add a block"), () => {
        const grip = host.element(p, b)?.querySelector(":scope > .block-handle > .grip");
        if (grip?.isConnected && host.blockEditable(p, b)) host.openSlashMenu(p, b, grip);
      }));
    }
    editingActions.push(item("link", L("\u590D\u5236\u533A\u5757\u94FE\u63A5", "Copy block link"), () => copyText(pageURL(p, { block: b.id }))));
    if (editTree) {
      editingActions.push(
        item("duplicate", L("\u521B\u5EFA\u526F\u672C", "Duplicate"), () => act(duplicateBlock)),
        item("corner", L("\u79FB\u52A8\u5230", "Move to"), () => act(moveBlock))
      );
    }
    if (editable && canRemoveBlockTree(p, [b]))
      editingActions.push(item("trash", L("\u5220\u9664\u533A\u5757", "Delete block"), () => act(host.removeBlock), null, "danger"));
    const collaboration = team?.collaboration ? team.collaboration.filter(isElement) : [item("comment", L("\u6DFB\u52A0\u8BC4\u8BBA", "Comment"), () => host.openComments(p, b, quoted?.text))];
    const ai = (team?.ai ?? []).filter(isElement);
    const extra = [
      ...options.format ?? [],
      !p.database ? item("checkSquare", L("\u9009\u62E9\u5185\u5BB9\u5757", "Select block"), () => S.selectBlocks?.(p, b)) : null,
      S.store?.private ? item("id", L("\u590D\u5236\u5185\u5BB9\u5757 ID", "Copy block ID"), () => copyText(b.id)) : null,
      editable && b.columns ? item("text", L("\u53D6\u6D88\u5206\u680F", "Remove columns"), () => act((p2, b2) => {
        const depth = nestedSlots(b2).length;
        const group = levelOf(b2, depth)?.id;
        if (!group || !host.blockEditable(p2, b2)) return;
        const targets = p2.blocks.filter((x) => x.columns === b2.columns && levelOf(x, depth)?.id === group);
        if (!canArrangeBlocks(p2, targets)) return toast(L("\u8BF7\u4FDD\u7559\u53D7\u4FDD\u62A4\u533A\u5757\u6240\u5728\u7684\u5206\u680F", "Keep the columns containing protected blocks."));
        change(title(p2), () => {
          for (const x of targets) removeLevel(x, depth);
        }, true, p2, "", "page");
      })) : null
    ].filter(isElement);
    const groups = [presentation, editingActions, collaboration, ai].filter((items) => items.length > 0);
    const actions = [...groups.flat(), ...extra];
    const body = div("block-menu-actions");
    const searchBox = input("", L("\u641C\u7D22\u533A\u5757\u64CD\u4F5C\u2026", "Search block actions\u2026"), draw, { autocomplete: "off" });
    const meta = div("block-menu-meta");
    const activity = span("block-menu-date");
    const locale = L("zh-CN", "en-US");
    const chars = [...text.replace(/\s/g, "")].length;
    const words = Intl.Segmenter ? [...new Intl.Segmenter(locale, { granularity: "word" }).segment(text)].filter((x) => x.isWordLike).length : text.trim().split(/\s+/).filter(Boolean).length;
    if (chars) meta.append(span("", L(words + " \u4E2A\u8BCD \xB7 " + chars + " \u4E2A\u5B57\u7B26", words + " words \xB7 " + chars + " characters")));
    if (S.team?.blockLastEdit && S.team.role(p) === 5 && !S.team.public) {
      const edit = div("block-menu-edit", span("", L("\u533A\u5757\u4E0A\u6B21\u7F16\u8F91", "Block last edited")), activity);
      edit.hidden = true;
      meta.prepend(edit);
      void S.team.blockLastEdit(p, b).then((info) => {
        if (!info || !activity.closest("#pop")) return;
        activity.textContent = [info.name, prettyTime(info.stamp, true)].filter(Boolean).join(" \xB7 ");
        edit.hidden = false;
        menu?.reposition?.();
      });
    }
    let menu;
    function draw() {
      closeFlyout(false, true);
      body.replaceChildren();
      actions.forEach((node) => node.classList.remove("current"));
      const q = searchBox.value.trim().toLocaleLowerCase(locale);
      if (q) {
        const matches = actions.filter((node) => (node.textContent || "").toLocaleLowerCase(locale).includes(q));
        append(body, matches.length ? matches : note(L("\u6CA1\u6709\u627E\u5230\u64CD\u4F5C", "No matching actions")));
        matches[0]?.classList.add("current");
      } else {
        groups.forEach((items, i) => append(body, i ? line() : null, items));
        if (extra.length) append(body, line(), submenu("more", L("\u66F4\u591A\u533A\u5757\u9009\u9879", "More block options"), () => extra));
      }
      menu?.reposition?.();
    }
    draw();
    menu = pop(target, [
      div("block-menu-head", kind ? icon(kind[0], 15) : icon("paragraph", 15), span("", kind ? L(kind[1], kind[2]) : L("\u533A\u5757\u64CD\u4F5C", "Block actions"))),
      div("page-menu-search", icon("search", 15), searchBox),
      body,
      meta
    ], { width: 278, align: "right", sheet: true, cls: "block-menu", focus: innerWidth > 680 ? searchBox : null, close: options.close });
    menu?.setAttribute("aria-label", L("\u533A\u5757\u64CD\u4F5C", "Block actions"));
  }
  function putBlock(p, b, next, opts = {}) {
    if (structureCommand(next.type) && !canEditStructure(p)) return;
    if (!canInsertAt(p, b, opts.source)) {
      toast(L("\u8BF7\u91CD\u65B0\u9009\u62E9\u63D2\u5165\u4F4D\u7F6E", "Choose an insertion point again"));
      return;
    }
    const tail = opts.followText ? block() : null;
    const index = p.blocks.indexOf(b);
    const after = index >= 0 ? blockSubtreeEnd(p.blocks, index) : -1;
    const replace = index >= 0 && Boolean(opts.replace || !opts.below && b.type === "text" && after === index + 1 && !plain(b.html));
    const at = replace ? index : after;
    const remove = replace ? 1 : 0;
    const extra = !tail && !host.richTypes.includes(next.type) && index >= 0 && at + remove === p.blocks.length ? block() : null;
    const inserted = tail ? [next, tail] : extra ? [next, extra] : [next];
    const paint = index >= 0 && !b.columns && !next.columns && !opts.label ? paragraphNodes(p, at, remove, inserted) : void 0;
    let applied = false;
    const mutate = () => {
      if (!placeBlocks(p.blocks, b, tail ? [next, tail] : [next], opts)) return;
      if (!host.richTypes.includes(next.type) && p.blocks.at(-1) === next) p.blocks.push(extra || block());
      applied = true;
    };
    if (paint) {
      changeSinglePage(p, mutate);
      if (applied && S.doc?.pages[p.id] === p) {
        S.releaseBlocks?.();
        if (!paint()) S.render();
      }
    } else {
      change(opts.label || title(p), mutate, true, p, "", "page");
    }
    host.focusBlock(p, tail || next, opts.select ? "all" : "end");
    return next;
  }
  function newDatabase(p, b, type, opts = {}) {
    const layout = type === "database" ? "table" : type;
    let next;
    change(title(p), () => {
      const doc = S.doc;
      if (!doc) return;
      const columns = layout === "chart" ? [col("title", L("\u540D\u79F0", "Name")), chartCategoryColumn(), col("number", L("\u6570\u503C", "Value"))] : [col("title", L("\u540D\u79F0", "Name")), col("multi", L("\u6807\u7B7E", "Tags"))];
      if (layout === "board") columns.splice(1, 0, col("status", L("\u72B6\u6001", "Status")));
      next = createDB(doc, p, "", columns);
      const db = next?.db ? doc.dbs[next.db] : void 0;
      if (next && db) {
        if (layout === "chart") {
          const kind = isChartKind(opts.chart) ? opts.chart : "column";
          next.views = [configureView(db, "chart", L(...chartTypeNames[kind]), { chart: kind }), newView("table", L("\u6570\u636E\u8868", "Table"))];
        } else {
          next.views = [configureView(db, layout)];
        }
        placeBlocks(p.blocks, b, [next], opts);
        if (p.blocks.at(-1) === next) p.blocks.push(block());
      }
    }, true, p);
    if (next) host.focusBlock(p, next);
  }
  function linkDatabase(p, b, opts = {}) {
    const doc = S.doc;
    if (!doc || !canEditStructure(p) || !canInsertAt(p, b, opts.source)) return;
    const ownsView = viewOwner();
    const available = (db) => {
      const current = S.doc, source = current?.pages[db.page];
      return !!current && !!source && !db.trash && !trashed(current, source) && canArrangeDatabase(db.id, source);
    };
    const dbs = Object.values(doc.dbs).filter(available);
    modal([
      modalHead(L("\u9009\u62E9\u6570\u636E\u6E90", "Select a data source")),
      div("modal-body", dbs.length ? dbs.map((db) => item("table", db.title || title(doc.pages[db.page]), () => {
        if (!ownsView()) return;
        const liveDoc = S.doc, current = liveDoc?.dbs[db.id];
        if (!liveDoc || !current || !available(current) || !canEditStructure(p) || !canInsertAt(p, b, opts.source)) {
          toast(L("\u63D2\u5165\u4F4D\u7F6E\u6216\u6570\u636E\u6E90\u6743\u9650\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9", "The insertion point or source access changed. Choose again."));
          return;
        }
        closeModal();
        const view = clone(sourceBlock(liveDoc, current)?.views?.[0] || newView());
        view.id = uid();
        putBlock(p, b, block("database", "", { db: current.id, linked: true, views: [view] }), opts);
      }, title(doc.pages[db.page]))) : note(L("\u6682\u65E0\u53EF\u5173\u8054\u7684\u6570\u636E\u6E90\uFF0C\u8BF7\u5148\u65B0\u5EFA\u6570\u636E\u5E93\u6216\u53D6\u5F97\u7F16\u8F91\u6743\u9650\u3002", "No available sources. Create a database or request edit access.")))
    ], { width: 470 });
  }
  function nestColumns(p, b, count) {
    if (!host.blockEditable(p, b) || !b.columns || b.depth || nestedSlots(b).length >= MAX_LEVELS - 1 || !canEditBlockTree(p, [b])) return;
    const run = host.subtree(p, b);
    const path = nestedSlots(b), id = uid(), widths = Array(count).fill(1);
    const created = Array.from({ length: count - 1 }, (_, i) => block("text", "", { ...slotOf(b), columnPath: [...path, { id, side: i + 1, widths }] }));
    change(title(p), () => {
      for (const row of run) row.columnPath = [...path, { id, side: 0, widths }];
      p.blocks.splice(p.blocks.indexOf(b) + run.length, 0, ...created);
    }, true, p, "", "page");
    host.focusBlock(p, created[0]);
  }
  function insertKind(p, b, type, opts = {}) {
    dismiss();
    if (!host.blockEditable(p, b) || structureCommand(type) && !canEditStructure(p)) return;
    if (databaseCommand(type)) {
      newDatabase(p, b, type, opts);
      return;
    }
    if (type === "linked") {
      linkDatabase(p, b, opts);
      return;
    }
    if (type === "link") {
      S.pickPage?.(L("\u94FE\u63A5\u5230\u9875\u9762", "Link to page"), (target) => putBlock(p, b, block("link", "", { page: target.id }), opts), (dest) => dest.id !== p.id);
      return;
    }
    if (type === "page") {
      if (S.team && !S.team.canNew(p)) return;
      const child = newPage("", p.id);
      if (pref.defaultFull) child.full = true;
      if (pref.defaultSmall) child.small = true;
      change(title(p), () => {
        const doc = S.doc;
        if (!doc) return;
        doc.pages[child.id] = child;
        placeBlocks(p.blocks, b, [block("page", "", { page: child.id })], opts);
        if (!pref.open.includes(p.id)) {
          pref.open.push(p.id);
          preferences();
        }
      }, false, p);
      S.navigate(child, { focus: true });
      return;
    }
    if (/^columns[3-6]?$/.test(type)) {
      const count = Number(type.slice(7)) || 2;
      const group = uid();
      const created = Array.from({ length: count }, (_, side) => block("text", "", { columns: group, side }));
      change(title(p), () => {
        placeBlocks(p.blocks, b, created, opts);
      }, true, p, "", "page");
      host.focusBlock(p, created[0]);
      return;
    }
    if (type === "clock" || type === "month" || type === "embed") {
      const kind = type === "month" ? "calendar" : type;
      if (kind === "embed") {
        const current = editablePageTarget(p);
        const source = opts.source || { type: b.type, html: b.html };
        widgetSettings({ kind }, (options) => {
          const page = current(), target = page && host.byId(page, b.id);
          if (!page || !target || !canInsertAt(page, target, source)) {
            toast(L("\u63D2\u5165\u4F4D\u7F6E\u6216\u6743\u9650\u5DF2\u53D8\u5316\uFF0C\u672A\u4FDD\u5B58\u3002\u8F93\u5165\u5185\u5BB9\u4ECD\u5728\u6B64\u5904\u3002", "The insertion point or access changed. Your draft is still here."));
            return false;
          }
          const node = putBlock(page, target, block("widget", "", options), opts);
          return !!node && page.blocks.includes(node);
        });
      } else putBlock(p, b, block("widget", "", { kind, tone: "cream" }), opts);
      return;
    }
    if (type === "bookmark" && !opts.url) {
      promptText(L("\u6DFB\u52A0\u7F51\u9875\u4E66\u7B7E", "Add web bookmark"), "", (value) => {
        const url = safeURL(value);
        if (url) putBlock(p, b, block("bookmark", "", { url, name: new URL(url).hostname }), opts);
      }, "https://");
      return;
    }
    const next = type === "date" ? block("text", dayKey()) : block(type, "", type === "table" ? simpleData() : type === "callout" ? { emoji: "\u{1F4A1}" } : type === "bookmark" && opts.url ? { url: opts.url, name: new URL(opts.url).hostname } : opts.media ? { media: opts.media } : {});
    putBlock(p, b, next, { ...opts, followText: type === "divider" || type === "toc" });
    if (host.mediaTypes.includes(type) && !opts.media) {
      queueMicrotask(() => {
        const el = host.element(p, next);
        if (!el) return;
        pickBlockMedia(el, p, next);
      });
    }
  }
  function dragBlock(p, b, el, grip) {
    if (grip) {
      grip.draggable = true;
      const begin = () => {
        dismiss();
        return S.drag = { type: "block", page: p.id, id: b.id, source: el, owner: b };
      };
      const clearSource = () => {
        if (S.drag?.source === el) S.drag = null;
      };
      touchMove(grip, el, "block", begin, clearSource, ".block[data-bid]", (t) => blockMenu(p, b, t));
      grip.ondragstart = (e) => {
        e.stopPropagation();
        const drag = begin();
        const controller = new AbortController(), { signal } = controller;
        const blocksRoot = el.closest(".blocks");
        const finish = () => {
          controller.abort();
          el.classList.remove("drag-source");
          blocksRoot?.classList.remove("bl-dragging");
          if (S.drag && S.drag !== drag) return;
          clearSource();
          $$(".drop-before,.drop-after,.drop-left,.drop-right").forEach((mark) => markEdge(mark));
        };
        grip.addEventListener("dragend", finish, { signal });
        window.addEventListener("blur", finish, { signal });
        window.addEventListener("bl:end", finish, { signal });
        window.addEventListener("keydown", (ev) => {
          if (ev.key === "Escape") finish();
        }, { capture: true, signal });
        document.addEventListener("visibilitychange", () => {
          if (document.hidden) finish();
        }, { signal });
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", plain(b.html) || b.type);
          e.dataTransfer.setDragImage(el, 12, 10);
        }
        requestAnimationFrame(() => {
          if (S.drag === drag && el.isConnected) {
            el.classList.add("drag-source");
            blocksRoot?.classList.add("bl-dragging");
          }
        });
      };
    }
    if (p.database) return;
    const clear = () => markEdge(el);
    const edge = (e, file) => {
      const r = pos(el);
      if (!file && e.dataTransfer && !b.columns && !b.depth && b.type !== "database") {
        if (e.clientX < r.left + 26) return "left";
        if (e.clientX > r.right - 30) return "right";
      }
      return e.clientY < r.top + r.height / 2 ? "before" : "after";
    };
    el.ondragover = (e) => {
      const dt = e.dataTransfer;
      if (!dt) return;
      const file = dt.types.includes("Files");
      if (!file && (S.drag?.type !== "block" || S.drag.page !== p.id || S.drag.id === b.id)) return;
      stop(e);
      markEdge(el, edge(e, file));
      dt.dropEffect = file ? "copy" : "move";
    };
    el.ondragleave = (e) => {
      if (!(e.relatedTarget instanceof Node) || !el.contains(e.relatedTarget)) clear();
    };
    el.ondrop = (e) => {
      const destination = edge(e, !!e.dataTransfer?.files.length);
      const before = destination === "before";
      const side = destination === "left" || destination === "right" ? destination : "";
      clear();
      if (e.dataTransfer?.files.length) {
        stop(e);
        insertMedia(p, p.blocks.indexOf(b), [...e.dataTransfer.files], { before });
        return;
      }
      if (S.drag?.type !== "block" || p.id !== S.drag.page) return;
      stop(e);
      const drag = S.drag, source = host.byId(p, drag.id);
      S.drag = null;
      if (!el.isConnected || !drag.source?.isConnected || drag.source.closest("[data-doc]") !== el.closest("[data-doc]") || !source || source !== drag.owner || !host.blockEditable(p, b) || !host.blockEditable(p, source)) return;
      const items = host.subtree(p, source);
      if (items.includes(b)) return;
      if (!canArrangeBlocks(p, items) || side && !canEditBlockTree(p, [b]) || (side || !sameBlockSlot(source, b)) && !canDetachColumns(p, items)) {
        toast(L("\u6B64\u64CD\u4F5C\u4F1A\u6539\u53D8\u53D7\u4FDD\u62A4\u7684\u533A\u5757\uFF0C\u5DF2\u4FDD\u7559\u539F\u4F4D\u7F6E", "This would change protected blocks. Kept the original position."));
        return;
      }
      const shift = (b.depth || 0) - (source.depth || 0);
      if (items.some((x) => (x.depth || 0) + shift > 8)) {
        toast(L("\u6B64\u5904\u7F29\u8FDB\u8FC7\u6DF1\uFF0C\u5DF2\u4FDD\u7559\u539F\u4F4D\u7F6E", "Too deeply nested. Blocks left in place."));
        return;
      }
      const sourceIdx = p.blocks.indexOf(source);
      const destRun = host.subtree(p, b);
      const destIdx = p.blocks.indexOf(b);
      const afterDest = before ? b : p.blocks[destIdx + destRun.length];
      const canLocal = !side && !blockColumnGroup(b) && !items.some(blockColumnGroup) && b.type !== "toggle" && !items.some((x) => x.type === "toggle");
      const paint = canLocal ? moveParagraphNodes(p, sourceIdx, items, afterDest) : void 0;
      changeRows(p, paint, () => {
        const ratios = /* @__PURE__ */ new Map();
        for (const x of p.blocks) {
          const colGroup = blockColumnGroup(x);
          if (colGroup && typeof x.columnRatio === "number" && Number.isFinite(x.columnRatio) && !ratios.has(colGroup)) ratios.set(colGroup, x.columnRatio);
        }
        p.blocks.splice(p.blocks.indexOf(source), items.length);
        const targetRun = host.subtree(p, b);
        const group = side ? uid() : blockColumnGroup(b);
        if (side) {
          for (const t of targetRun) {
            t.columns = group;
            t.side = side === "left" ? 1 : 0;
          }
        }
        for (const x of items) {
          x.depth = (x.depth || 0) + shift;
          clearSlot(x);
          if (side) {
            x.columns = group;
            x.side = 1 - (b.side ?? 0);
          } else if (group) inheritSlot(x, b);
        }
        const targetIdx = p.blocks.indexOf(b);
        const insertAt = side ? side === "right" ? targetIdx + targetRun.length : targetIdx : before ? targetIdx : targetIdx + targetRun.length;
        p.blocks = p.blocks.slice(0, insertAt).concat(items, p.blocks.slice(insertAt));
        normalizeColumnGroups(p.blocks, ratios);
      });
    };
  }
  return {
    canInsertAt,
    duplicateBlock,
    moveBlocks,
    moveBlock,
    turnIntoPage,
    asType,
    turnBlocksType,
    typeActions,
    convert,
    convertBlocks,
    blockMenu,
    putBlock,
    newDatabase,
    linkDatabase,
    insertKind,
    dragBlock
  };
}
export {blockColumnGroup, chartCategoryColumn, chartTerms, chartTypeForQuery, chartTypeNames, columnPlacement, configureView, createEditorStructure, databaseCommand, placeBlocks, structureCommand}
