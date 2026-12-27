// Auto-generated from web/editor.ts by ops/web-build.ts. Do not edit directly.
import {S, change, typing, title, editing, locationFor, pageURL, canEditStructure} from './state.js'
import {workspaceName, newPage, block, blockTrees, canMergeBlocks, normalizeColumnGroups, shiftBlockSubtree, splicePastedBlocks, pages, ancestors, trashed, blockSubtreeEnd, extractTrees, duplicateTrees, indentTrees, newView, createDB, col, layouts, sourceBlock, dayKey, uid, clone, clamp, safeURL, colors} from './model.js'
import {$, $$, h, div, span, grow, append, btn, ib, icon, input, toggle, label, item, line, note, checkbox, pageIcon, pop, submenu, closeFlyout, hasPop, dismiss, pos, modal, modalHead, closeModal, promptText, copyText, toast, tip, L, pref, preferences, stop, prettyTime, isComposingInput} from './ui.js'
import {cleanHTML, fillRich, plain, textHTML, saveRange, restoreRange, insertRich, wrapRange, splitAt, caret, offsetOf, inlineMarkdown, parseMarkdown, colorList, linkPrompt, setupRich, typingMarks} from './rich.js'
import {simpleTable, simpleData} from './simple.js'
import {parseDelimited} from './model.js'
import {setupSelection, removeBlocks, canEditBlockTree, readBlockClipboard, copiedHTML} from './blocks.js'
import {importedCaption} from './model.js'
import {mediaBlock, mediaPicker, pickBlockMedia, previewNode, insertMedia, mediaKind, linkMedia, embedURL} from './media.js'
import {touchMove, moving, markEdge, animateUI, flashCopied} from './motion.js'
import {templateGallery} from './templates.js'
const blockTypes = {
  text: ["paragraph", "\u6587\u672C", "Text", "\u666E\u901A\u6BB5\u843D", "plain paragraph"],
  h1: ["h1", "\u4E00\u7EA7\u6807\u9898", "Heading 1", "\u5927\u6807\u9898", "h1 #"],
  h2: ["h2", "\u4E8C\u7EA7\u6807\u9898", "Heading 2", "\u4E2D\u6807\u9898", "h2 ##"],
  h3: ["h3", "\u4E09\u7EA7\u6807\u9898", "Heading 3", "\u5C0F\u6807\u9898", "h3 ###"],
  page: ["addPage", "\u5B50\u9875\u9762", "Page", "\u521B\u5EFA\u4E00\u4E2A\u5D4C\u5957\u9875\u9762", "subpage"],
  todo: ["checkSquare", "\u5F85\u529E\u5217\u8868", "To-do list", "\u8BB0\u5F55\u5E76\u52FE\u9009\u4EFB\u52A1", "check checklist []"],
  bullet: ["list", "\u65E0\u5E8F\u5217\u8868", "Bulleted list", "\u7528\u5706\u70B9\u5206\u9694\u6761\u76EE", "bullet -"],
  number: ["number", "\u6709\u5E8F\u5217\u8868", "Numbered list", "\u81EA\u52A8\u7F16\u53F7", "number 1."],
  toggle: ["right", "\u6298\u53E0\u5217\u8868", "Toggle list", "\u5C55\u5F00\u6216\u6536\u8D77\u5B50\u5185\u5BB9", "toggle >"],
  quote: ["quote", "\u5F15\u7528", "Quote", "\u7A81\u51FA\u4E00\u6BB5\u8BDD", "quote"],
  callout: ["bulb", "\u6807\u6CE8", "Callout", "\u5E26\u56FE\u6807\u7684\u63D0\u793A\u6846", "callout"],
  divider: ["divider", "\u5206\u5272\u7EBF", "Divider", "\u5206\u9694\u5185\u5BB9", "line ---"],
  table: ["table", "\u7B80\u5355\u8868\u683C", "Simple table", "\u81EA\u7531\u7F16\u8F91\u884C\u548C\u5217", "table \u8868\u683C"],
  database: ["table", "\u8868\u683C\u89C6\u56FE \xB7 \u6570\u636E\u5E93", "Table view \xB7 Database", "\u7528\u5C5E\u6027\u3001\u89C6\u56FE\u548C\u7B5B\u9009\u7BA1\u7406\u8BB0\u5F55", "database table view inline \u5185\u5D4C \u8868\u683C"],
  board: ["board", "\u770B\u677F\u89C6\u56FE", "Board view", "\u6309\u72B6\u6001\u5206\u7EC4\u5E76\u62D6\u52A8\u5361\u7247", "board kanban"],
  gallery: ["gallery", "\u753B\u5ECA\u89C6\u56FE", "Gallery view", "\u5C55\u793A\u56FE\u7247\u4E0E\u5361\u7247", "gallery"],
  list: ["list", "\u5217\u8868\u89C6\u56FE", "List view", "\u7D27\u51D1\u7684\u6570\u636E\u5E93\u5217\u8868", "list view"],
  calendar: ["calendar", "\u65E5\u5386\u89C6\u56FE", "Calendar view", "\u6309\u65E5\u671F\u6392\u5217\u8BB0\u5F55", "calendar"],
  timeline: ["timeline", "\u65F6\u95F4\u7EBF\u89C6\u56FE", "Timeline view", "\u5C55\u793A\u8DE8\u5929\u8BA1\u5212", "timeline"],
  chart: ["chart", "\u56FE\u8868\u89C6\u56FE", "Chart view", "\u67F1\u72B6\u56FE\u3001\u6761\u5F62\u56FE\u3001\u6298\u7EBF\u56FE\u6216\u73AF\u5F62\u56FE", "chart \u56FE\u8868 \u67F1\u72B6\u56FE \u6761\u5F62\u56FE \u6298\u7EBF\u56FE \u73AF\u5F62\u56FE \u997C\u56FE bar column line donut pie"],
  form: ["form", "\u8868\u5355\u89C6\u56FE", "Form view", "\u901A\u8FC7\u8868\u5355\u5F55\u5165\u6570\u636E\u5E93", "form"],
  linked: ["arrowUpRight", "\u5173\u8054\u6570\u636E\u5E93\u89C6\u56FE", "Linked view of database", "\u5728\u8FD9\u91CC\u663E\u793A\u53E6\u4E00\u4E2A\u6570\u636E\u5E93", "linked database"],
  image: ["image", "\u56FE\u7247", "Image", "\u4E0A\u4F20\u6216\u5D4C\u5165\u56FE\u7247", "photo image"],
  video: ["video", "\u89C6\u9891", "Video", "\u4E0A\u4F20\u6216\u5D4C\u5165\u89C6\u9891", "movie mp4 video"],
  audio: ["audio", "\u97F3\u9891", "Audio", "\u63D2\u5165\u97F3\u9891\u64AD\u653E\u5668", "music mp3"],
  file: ["clip", "\u6587\u4EF6", "File", "\u4E0A\u4F20\u4E00\u4E2A\u9644\u4EF6", "attachment file"],
  bookmark: ["link", "\u7F51\u9875\u4E66\u7B7E", "Web bookmark", "\u4FDD\u5B58\u7F51\u9875\u5165\u53E3", "url bookmark"],
  code: ["code", "\u4EE3\u7801", "Code", "\u63D2\u5165\u7B49\u5BBD\u4EE3\u7801\u5757", "code"],
  link: ["arrowUpRight", "\u94FE\u63A5\u5230\u9875\u9762", "Link to page", "\u5F15\u7528\u5DE5\u4F5C\u533A\u4E2D\u7684\u9875\u9762", "link to page"],
  toc: ["list", "\u76EE\u5F55", "Table of contents", "\u81EA\u52A8\u6536\u96C6\u5F53\u524D\u9875\u6807\u9898", "toc"],
  columns: ["panel", "\u4E24\u680F", "2 columns", "\u5E76\u6392\u6392\u7248", "columns 2col \u4E24\u680F \u5206\u680F"],
  columns3: ["panel", "\u4E09\u680F", "3 columns", "\u4E09\u5217\u5E76\u6392\u6392\u7248", "columns3 3col \u4E09\u680F \u5206\u680F"],
  date: ["calendar", "\u4ECA\u5929\u7684\u65E5\u671F", "Today", "\u63D2\u5165\u4ECA\u5929\u7684\u65E5\u671F", "today \u4ECA\u5929"]
};
const richTypes = ["text", "h1", "h2", "h3", "todo", "bullet", "number", "toggle", "quote", "callout", "code"];
const lists = ["bullet", "number", "todo"];
const mediaTypes = ["image", "video", "audio", "file"];
const placeholders = { h1: ["\u4E00\u7EA7\u6807\u9898", "Heading 1"], h2: ["\u4E8C\u7EA7\u6807\u9898", "Heading 2"], h3: ["\u4E09\u7EA7\u6807\u9898", "Heading 3"], todo: ["\u5F85\u529E", "To-do"], bullet: ["\u5217\u8868", "List"], number: ["\u5217\u8868", "List"], toggle: ["\u6298\u53E0\u5217\u8868", "Toggle"], quote: ["\u5F15\u7528", "Quote"], callout: ["\u5199\u70B9\u4EC0\u4E48\u2026", "Callout"], code: ["\u8F93\u5165\u4EE3\u7801\u2026", "Type code\u2026"] };
const byId = (p, id) => p.blocks.find((b) => b.id === id);
const element = (p, b) => $('[data-doc="' + p.id + '"] .block[data-bid="' + (b?.id || b) + '"]');
let slash = null;
function subtree(p, b) {
  const i = p.blocks.indexOf(b);
  if (i < 0) return [];
  return p.blocks.slice(i, blockSubtreeEnd(p.blocks, i));
}
function focusBlock(p, b, at = "end") {
  queueMicrotask(() => {
    const target = element(p, b);
    if (!target) return;
    const field2 = $(".rich,.simple-edit,.db-title", target);
    if (!field2) {
      target.scrollIntoView({ block: "nearest" });
      return;
    }
    caret(field2, at);
    if (!field2.textContent) field2.scrollIntoView({ block: "nearest" });
  });
}
function addText(p, idx, depth = 0) {
  const next = block("text", "", { depth });
  change(title(p), () => p.blocks.splice(idx, 0, next), true, p);
  focusBlock(p, next);
}
function removeBlock(p, b) {
  removeBlocks(p, [b], true);
}
const blockEditable = (p, b) => S.doc?.pages[p.id] === p && p.blocks.includes(b) && !p.locked && !p.database && (!S.team || S.team.canEdit(p));
function duplicateBlock(p, b) {
  if (!blockEditable(p, b) || !canEditBlockTree(p, [b])) return;
  let copy;
  change(title(p), () => {
    copy = duplicateTrees(S.doc, p, subtree(p, b), L(" \u526F\u672C", " copy"))[0];
  }, true, p);
  focusBlock(p, copy);
}
function moveBlocks(p, roots) {
  const list = roots.filter((b) => blockEditable(p, b));
  if (!list.length) return;
  if (!canEditBlockTree(p, list)) return;
  const run = blockTrees(p.blocks, list);
  const canMoveTo = (dest, batch) => dest && S.doc.pages[dest.id] === dest && !dest.locked && !dest.database && dest.id !== p.id && (!S.team || S.team.canEdit(dest)) && (canEditStructure(dest) || !batch.some((x) => structureCommand(x.type))) && !ancestors(S.doc, dest.id).some((x) => batch.some((y) => y.type === "page" && y.page === x.id || y.type === "database" && !y.linked && y.db === x.db));
  S.pickPage(L("\u79FB\u52A8\u5230", "Move to"), (dest) => {
    if (!list.every((b) => blockEditable(p, b)) || !canEditBlockTree(p, list)) return;
    const liveRun = blockTrees(p.blocks, list);
    if (!liveRun.length || !canMoveTo(dest, liveRun)) return;
    S.releaseBlocks?.();
    change(title(dest), () => {
      extractTrees(p, liveRun, dest);
      for (const x of liveRun) {
        if (x.type === "page" && S.doc.pages[x.page]?.parent === p.id) S.doc.pages[x.page].parent = dest.id;
        if (x.type === "database" && !x.linked) {
          const db = S.doc.dbs[x.db];
          if (db?.page === p.id) {
            for (const id of [...db.order, ...db.templates]) if (S.doc.pages[id]?.parent === db.page) S.doc.pages[id].parent = dest.id;
            db.page = dest.id;
          }
        }
      }
      for (const b of liveRun) dest.blocks.push(b);
      p.updated = Date.now();
    }, true, dest);
    toast(L("\u5DF2\u79FB\u52A8\u5230\u300C", "Moved to \u201C") + title(dest) + L("\u300D", "\u201D"), L("\u6253\u5F00", "Open"), () => S.navigate(dest));
  }, (dest) => canMoveTo(dest, run));
}
function moveBlock(p, b) {
  moveBlocks(p, [b]);
}
function turnIntoPage(p, b) {
  if (!blockEditable(p, b) || !richTypes.includes(b.type) || !canEditStructure(p)) return;
  if (S.team && !S.team.canNew(p)) return;
  const run = subtree(p, b);
  const baseDepth = b.depth || 0;
  const child = newPage(plain(b.html).trim(), p.id);
  if (pref.defaultFull) child.full = true;
  if (pref.defaultSmall) child.small = true;
  const nested = run.slice(1);
  change(L("\u8F6C\u6362\u4E3A\u5B50\u9875\u9762", "Turn into page"), () => {
    S.doc.pages[child.id] = child;
    if (nested.length) {
      child.blocks = nested.map((x) => {
        const copy = { ...x, depth: Math.max(0, (x.depth || 0) - baseDepth - 1) };
        delete copy.columns;
        delete copy.side;
        if (copy.type === "page" && S.doc.pages[copy.page]) S.doc.pages[copy.page].parent = child.id;
        if (copy.type === "database" && !copy.linked && S.doc.dbs[copy.db]) {
          const db = S.doc.dbs[copy.db];
          for (const id of [...db.order, ...db.templates]) if (S.doc.pages[id]?.parent === db.page) S.doc.pages[id].parent = child.id;
          db.page = child.id;
        }
        return copy;
      });
    }
    const linkBlock = block("page", "", { page: child.id, depth: baseDepth, ...b.columns ? { columns: b.columns, side: b.side } : {} });
    p.blocks.splice(p.blocks.indexOf(b), run.length, linkBlock);
    if (!pref.open.includes(p.id)) {
      pref.open.push(p.id);
      preferences();
    }
  }, true, p);
  toast(L("\u5DF2\u8F6C\u6362\u4E3A\u5B50\u9875\u9762", "Turned into page"), L("\u6253\u5F00", "Open"), () => S.navigate(child, { focus: true }));
}
function asType(p, b, type) {
  if (!richTypes.includes(type) || b.type === type || !blockEditable(p, b)) return;
  change(title(p), () => {
    b.type = type;
    if (type === "todo") b.checked = false;
    if (type === "callout") b.emoji = b.emoji || "\u{1F4A1}";
  }, true, p);
  focusBlock(p, b);
}
function turnBlocksType(p, items, type) {
  if (!richTypes.includes(type)) return;
  const targets = items.filter((b) => blockEditable(p, b) && richTypes.includes(b.type) && b.type !== type);
  if (!targets.length) return;
  change(title(p), () => {
    for (const b of targets) {
      b.type = type;
      if (type === "todo") b.checked = false;
      if (type === "callout") b.emoji = b.emoji || "\u{1F4A1}";
    }
  }, true, p);
}
function typeActions(p, b) {
  return [
    ...richTypes.map((type) => {
      const [ic, zh, en] = blockTypes[type];
      return item(ic, L(zh, en), () => asType(p, b, type), b.type === type ? icon("check", 16) : null);
    }),
    ...canEditStructure(p) ? [line(), item("addPage", L("\u5B50\u9875\u9762", "Page"), () => turnIntoPage(p, b), "\u2318 \u2325 9")] : []
  ];
}
function convert(p, b, target, close) {
  pop(target, [label(L("\u8F6C\u6362\u4E3A", "Turn into")), typeActions(p, b)], { width: 228, close });
}
function convertBlocks(p, items, target) {
  const rich = items.filter((b) => richTypes.includes(b.type));
  if (!rich.length) return;
  const uniform = rich.every((b) => b.type === rich[0].type) ? rich[0].type : "";
  pop(target, [label(L("\u6279\u91CF\u8F6C\u6362\u4E3A", "Turn into")), ...richTypes.map((type) => {
    const [ic, zh, en] = blockTypes[type];
    return item(ic, L(zh, en), () => turnBlocksType(p, items, type), uniform === type ? icon("check", 16) : null);
  })], { width: 218, above: true, sheet: true });
}
function blockMenu(p, b, target, options = {}) {
  const editable2 = blockEditable(p, b);
  const editTree = editable2 && canEditBlockTree(p, [b]);
  const text = plain(b.html || "") || (b.cells || []).flat().map(plain).join(" ");
  const quoted = options.selection;
  const team = S.team?.blockItems(p, b, quoted);
  const kind = blockTypes[b.type];
  const presentation = editable2 && richTypes.includes(b.type) ? [
    submenu("refresh", L("\u8F6C\u6362\u4E3A", "Turn into"), () => typeActions(p, b)),
    submenu("palette", L("\u533A\u5757\u989C\u8272", "Block color"), () => colorList((c, bg) => {
      if (!blockEditable(p, b)) return false;
      change(title(p), () => {
        b.color = c;
        b.bg = !!c && bg;
      }, true, p);
    }, { fg: b.bg ? "" : b.color || "", bg: b.bg ? b.color || "" : "" }), { mobileSheet: true })
  ] : [];
  const docWidth = editable2 && element(p, b)?.closest(".doc")?.clientWidth;
  const compact = matchMedia("(max-width:680px), (hover:none), (pointer:coarse)").matches || docWidth > 0 && docWidth <= 600;
  const editingActions = [
    editable2 && compact ? item("plus", L("\u6DFB\u52A0\u5185\u5BB9\u5757", "Add a block"), () => {
      const grip = element(p, b)?.querySelector(":scope > .block-handle > .grip");
      if (grip?.isConnected && blockEditable(p, b)) slashMenu(p, b, grip);
    }) : null,
    item("link", L("\u590D\u5236\u533A\u5757\u94FE\u63A5", "Copy block link"), () => copyText(pageURL(p, { block: b.id }))),
    editTree ? item("duplicate", L("\u521B\u5EFA\u526F\u672C", "Duplicate"), () => duplicateBlock(p, b)) : null,
    editTree ? item("corner", L("\u79FB\u52A8\u5230", "Move to"), () => moveBlock(p, b)) : null,
    editTree ? item("trash", L("\u5220\u9664\u533A\u5757", "Delete block"), () => {
      if (blockEditable(p, b)) removeBlock(p, b);
    }, null, "danger") : null
  ].filter(Boolean);
  const collaboration = team?.collaboration ?? [item("comment", L("\u6DFB\u52A0\u8BC4\u8BBA", "Comment"), () => comments(p, b, quoted?.text))];
  const ai = team?.ai ?? [];
  const extra = [
    ...options.format ?? [],
    !p.database ? item("checkSquare", L("\u9009\u62E9\u5185\u5BB9\u5757", "Select block"), () => S.selectBlocks(p, b)) : null,
    S.store.private ? item("id", L("\u590D\u5236\u5185\u5BB9\u5757 ID", "Copy block ID"), () => copyText(b.id)) : null,
    editable2 && b.columns ? item("text", L("\u53D6\u6D88\u5206\u680F", "Remove columns"), () => {
      if (blockEditable(p, b)) change(title(p), () => {
        for (const x of p.blocks) if (x.columns === b.columns) {
          delete x.columns;
          delete x.side;
        }
      }, true, p);
    }) : null
  ].filter(Boolean);
  const groups = [presentation, editingActions, collaboration, ai].filter((items) => items.length);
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
      menu?.reposition();
    });
  }
  let menu;
  function draw() {
    closeFlyout(false, true);
    body.replaceChildren();
    actions.forEach((node) => node.classList.remove("current"));
    const q = searchBox.value.trim().toLocaleLowerCase(locale);
    if (q) {
      const matches = actions.filter((node) => node.textContent.toLocaleLowerCase(locale).includes(q));
      append(body, matches.length ? matches : note(L("\u6CA1\u6709\u627E\u5230\u64CD\u4F5C", "No matching actions")));
      matches[0]?.classList.add("current");
    } else {
      groups.forEach((items, i) => append(body, i ? line() : null, items));
      if (extra.length) append(body, line(), submenu("more", L("\u66F4\u591A\u533A\u5757\u9009\u9879", "More block options"), () => extra));
    }
    menu?.reposition();
  }
  draw();
  menu = pop(target, [
    div("block-menu-head", kind ? icon(kind[0], 15) : icon("paragraph", 15), span("", kind ? L(kind[1], kind[2]) : L("\u533A\u5757\u64CD\u4F5C", "Block actions"))),
    div("page-menu-search", icon("search", 15), searchBox),
    body,
    meta
  ], { width: 278, align: "right", sheet: true, cls: "block-menu", focus: innerWidth > 680 ? searchBox : null, close: options.close });
  menu.setAttribute("aria-label", L("\u533A\u5757\u64CD\u4F5C", "Block actions"));
}
function canInsertAt(p, b, source) {
  return blockEditable(p, b) && (!source || b.type === source.type && b.html === source.html);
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
      node.columns = b.columns;
      node.side = b.side;
      if (b.columnRatio != null) node.columnRatio = b.columnRatio;
    }
  }
  if (replace && items[0].type !== "page") items[0].id = b.id;
  blocks.splice(replace ? index : after, replace ? 1 : 0, ...items);
  opts.onInserted?.();
  return true;
}
function putBlock(p, b, next, opts = {}) {
  if (structureCommand(next.type) && !canEditStructure(p)) return;
  if (!canInsertAt(p, b, opts.source)) {
    toast(L("\u8BF7\u91CD\u65B0\u9009\u62E9\u63D2\u5165\u4F4D\u7F6E", "Choose an insertion point again"));
    return;
  }
  const tail = opts.followText ? block() : null;
  change(opts.label || title(p), () => {
    if (!placeBlocks(p.blocks, b, tail ? [next, tail] : [next], opts)) return;
    if (!richTypes.includes(next.type) && p.blocks.at(-1) === next) p.blocks.push(block());
  }, true, p);
  focusBlock(p, tail || next, opts.select ? "all" : "end");
  return next;
}
const chartTypeNames = { bar: ["\u6761\u5F62\u56FE", "Horizontal bar"], column: ["\u67F1\u72B6\u56FE", "Vertical bar"], line: ["\u6298\u7EBF\u56FE", "Line chart"], donut: ["\u73AF\u5F62\u56FE", "Donut chart"] };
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
  return col("select", L("\u5206\u7C7B", "Category"), void 0, { options: [
    { name: L("\u5206\u7C7B A", "Category A"), color: "blue" },
    { name: L("\u5206\u7C7B B", "Category B"), color: "green" },
    { name: L("\u5206\u7C7B C", "Category C"), color: "orange" }
  ] });
}
function configureView(db, layout, name, opts = {}) {
  const v = newView(layout, name || L(...layouts[layout]));
  if (["board", "chart"].includes(layout)) {
    let group = db.columns.find((c) => c.type === "status") || db.columns.find((c) => ["select", "multi", "check", "relation"].includes(c.type));
    if (!group) {
      group = layout === "chart" ? chartCategoryColumn() : col("status", L("\u72B6\u6001", "Status"));
      db.columns.push(group);
    }
    v.group = group.id;
    if (layout === "board") v.hidden = [group.id];
  }
  if (layout === "chart") {
    v.chart = ["bar", "column", "line", "donut"].includes(opts?.chart) ? opts.chart : "column";
    const measure = db.columns.find((c) => ["number", "formula", "rollup"].includes(c.type));
    if (measure) v.chartValue = measure.id;
  }
  if (["calendar", "timeline"].includes(layout)) {
    let date = db.columns.find((c) => c.type === "date");
    if (!date) {
      date = col("date", L("\u65E5\u671F", "Date"));
      db.columns.push(date);
    }
    v.date = date.id;
  }
  return v;
}
function newDatabase(p, b, type, opts = {}) {
  const layout = type === "database" ? "table" : type;
  let next;
  change(title(p), () => {
    const columns = layout === "chart" ? [col("title", L("\u540D\u79F0", "Name")), chartCategoryColumn(), col("number", L("\u6570\u503C", "Value"))] : [col("title", L("\u540D\u79F0", "Name")), col("multi", L("\u6807\u7B7E", "Tags"))];
    if (layout === "board") columns.splice(1, 0, col("status", L("\u72B6\u6001", "Status")));
    next = createDB(S.doc, p, "", columns);
    const db = S.doc.dbs[next.db];
    if (layout === "chart") {
      const kind = ["bar", "column", "line", "donut"].includes(opts.chart) ? opts.chart : "column";
      next.views = [configureView(db, "chart", L(...chartTypeNames[kind]), { chart: kind }), newView("table", L("\u6570\u636E\u8868", "Table"))];
    } else {
      next.views = [configureView(db, layout)];
    }
    placeBlocks(p.blocks, b, [next], opts);
    if (p.blocks.at(-1) === next) p.blocks.push(block());
  }, true, p);
  focusBlock(p, next);
}
function linkDatabase(p, b, opts = {}) {
  const dbs = Object.values(S.doc.dbs).filter((db) => !db.trash && !trashed(S.doc, S.doc.pages[db.page]));
  modal([modalHead(L("\u9009\u62E9\u6570\u636E\u6E90", "Select a data source")), div("modal-body", dbs.length ? dbs.map((db) => item("table", db.title || title(S.doc.pages[db.page]), () => {
    closeModal();
    const view = clone(sourceBlock(S.doc, db)?.views[0] || newView());
    view.id = uid();
    putBlock(p, b, block("database", "", { db: db.id, linked: true, views: [view] }), opts);
  }, title(S.doc.pages[db.page]))) : note(L("\u8BF7\u5148\u65B0\u5EFA\u4E00\u4E2A\u6570\u636E\u5E93\u3002", "Create a database first.")))], { width: 470 });
}
const databaseCommand = (type) => type === "database" || Object.hasOwn(layouts, type) && type !== "table";
const structureCommand = (type) => databaseCommand(type) || ["linked", "link", "page"].includes(type);
function insertKind(p, b, type, opts = {}) {
  dismiss();
  if (!blockEditable(p, b) || structureCommand(type) && !canEditStructure(p)) return;
  if (databaseCommand(type)) return newDatabase(p, b, type, opts);
  if (type === "linked") return linkDatabase(p, b, opts);
  if (type === "link") return S.pickPage(L("\u94FE\u63A5\u5230\u9875\u9762", "Link to page"), (target) => putBlock(p, b, block("link", "", { page: target.id }), opts), (dest) => dest.id !== p.id);
  if (type === "page") {
    if (S.team && !S.team.canNew(p)) return;
    const child = newPage("", p.id);
    if (pref.defaultFull) child.full = true;
    if (pref.defaultSmall) child.small = true;
    change(title(p), () => {
      S.doc.pages[child.id] = child;
      placeBlocks(p.blocks, b, [block("page", "", { page: child.id })], opts);
      if (!pref.open.includes(p.id)) {
        pref.open.push(p.id);
        preferences();
      }
    }, false, p);
    S.navigate(child, { focus: true });
    return;
  }
  if (type === "columns" || type === "columns3") {
    const count = type === "columns3" ? 3 : 2;
    const group = uid(), created = Array.from({ length: count }, (_, side) => block("text", "", { columns: group, side }));
    change(title(p), () => {
      placeBlocks(p.blocks, b, created, opts);
    }, true, p);
    focusBlock(p, created[0]);
    return;
  }
  if (type === "bookmark" && !opts.url) {
    return promptText(L("\u6DFB\u52A0\u7F51\u9875\u4E66\u7B7E", "Add web bookmark"), "", (value) => {
      const url = safeURL(value);
      if (url) putBlock(p, b, block("bookmark", "", { url, name: new URL(url).hostname }), opts);
    }, "https://");
  }
  const next = type === "date" ? block("text", dayKey()) : block(type, "", type === "table" ? simpleData() : type === "callout" ? { emoji: "\u{1F4A1}" } : type === "bookmark" ? { url: opts.url, name: new URL(opts.url).hostname } : opts.media ? { media: opts.media } : {});
  putBlock(p, b, next, { ...opts, followText: type === "divider" || type === "toc" });
  if (mediaTypes.includes(type) && !opts.media) {
    queueMicrotask(() => {
      const el = element(p, next);
      if (!el) return;
      pickBlockMedia(el, p, next);
    });
  }
}
const slashShortcuts = { h1: "#", h2: "##", h3: "###", todo: "[]", bullet: "-", number: "1.", toggle: ">", quote: '"', callout: "!", divider: "---", code: "```" };
const slashNames = { h1: "\u6807\u9898 1", h2: "\u6807\u9898 2", h3: "\u6807\u9898 3", page: "\u9875\u9762" };
const slashGroups = {
  suggestions: ["\u5EFA\u8BAE", "Suggestions"],
  basic: ["\u57FA\u672C\u533A\u5757", "Basic blocks"],
  database: ["\u6570\u636E\u5E93", "Databases"],
  media: ["\u5A92\u4F53", "Media"],
  advanced: ["\u9AD8\u7EA7\u533A\u5757", "Advanced blocks"],
  ai: ["AI", "AI"]
};
const builtins = Object.entries(blockTypes).map(([id, [icon2, zh, en, hint, other]]) => {
  const group = databaseCommand(id) || id === "linked" ? "database" : mediaTypes.includes(id) || id === "bookmark" ? "media" : ["toc", "columns", "columns3", "date", "link", "code"].includes(id) ? "advanced" : "basic";
  return { id, icon: id === "page" ? "page" : icon2, zh: slashNames[id] || zh, en, aliases: [zh, hint, other].join(" "), group, shortcut: slashShortcuts[id] };
});
const commandTerm = (text) => text.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, "");
const commandChars = {
  \u6A19: "\u6807",
  \u984C: "\u9898",
  \u7D1A: "\u7EA7",
  \u78BC: "\u7801",
  \u8FA6: "\u529E",
  \u7121: "\u65E0",
  \u647A: "\u6298",
  \u758A: "\u53E0",
  \u8A3B: "\u6CE8",
  \u7C21: "\u7B80",
  \u55AE: "\u5355",
  \u6578: "\u6570",
  \u64DA: "\u636E",
  \u5EAB: "\u5E93",
  \u8CC7: "\u8D44",
  \u95DC: "\u5173",
  \u806F: "\u8054",
  \u5716: "\u56FE",
  \u689D: "\u6761",
  \u7DDA: "\u7EBF",
  \u74B0: "\u73AF",
  \u9905: "\u997C",
  \u72C0: "\u72B6",
  \u9577: "\u957F",
  \u6A6B: "\u6A2A",
  \u5713: "\u5706",
  \u8996: "\u89C6",
  \u983B: "\u9891",
  \u8A0A: "\u8BAF",
  \u66F8: "\u4E66",
  \u7C64: "\u7B7E",
  \u7C3D: "\u7B7E",
  \u7DB2: "\u7F51",
  \u9023: "\u8FDE",
  \u7D50: "\u7ED3",
  \u93C8: "\u94FE",
  \u9304: "\u5F55",
  \u5169: "\u4E24",
  \u6B04: "\u680F",
  \u9801: "\u9875",
  \u6642: "\u65F6",
  \u9593: "\u95F4",
  \u756B: "\u753B",
  \u66C6: "\u5386",
  \u6703: "\u4F1A",
  \u8B70: "\u8BAE",
  \u7E3D: "\u603B",
  \u5BEB: "\u5199",
  \u5340: "\u533A",
  \u584A: "\u5757",
  \u54E1: "\u5458",
  \u8A18: "\u8BB0",
  \u5167: "\u5185",
  \u5B78: "\u5B66",
  \u8A71: "\u8BDD"
};
function commandQuery(text) {
  return commandTerm(text).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[\u3400-\u9fff]/g, (ch) => commandChars[ch] || ch);
}
const commandPrefixes = {
  text: ["wenben", "wb", "duanluo", "dl", "plainparagraph"],
  h1: ["biaoti1", "bt1", "yijibiaoti", "yjbt", "dabiaoti"],
  h2: ["biaoti2", "bt2", "erjibiaoti", "ejbt", "zhongbiaoti"],
  h3: ["biaoti3", "bt3", "sanjibiaoti", "sjbt", "xiaobiaoti"],
  page: ["yemian", "ym", "ziyemian", "zym"],
  todo: ["daibanliebiao", "db", "renwu", "todolist"],
  bullet: ["wuxuliebiao", "wxlb"],
  number: ["youxuliebiao", "yxlb"],
  toggle: ["zhedieliebiao", "zd"],
  quote: ["yinyong", "yy"],
  callout: ["biaozhu", "bz"],
  divider: ["fengexian", "fgx"],
  table: ["biaoge", "bg", "jiandanbiaoge", "jdbg"],
  database: ["\u8D44\u6599\u5E93", "shujuku", "sjk", "ziliaoku", "zlk"],
  linked: ["guanlianshujuku", "gl", "linkeddatabase"],
  board: ["kanban", "kb"],
  gallery: ["hualang", "hl"],
  list: ["liebiao", "lb"],
  calendar: ["rili", "rl"],
  timeline: ["shijianxian", "sjx"],
  form: ["biaodan", "bd"],
  chart: ["tubiao", "tb", ...Object.values(chartTerms).flat()],
  image: ["tupian", "tp"],
  video: ["\u5F71\u7247", "\u89C6\u8BAF", "shipin", "sp", "yingpian"],
  audio: ["\u97F3\u8BAF", "yinpin", "yp"],
  file: ["wenjian", "wj", "fujian"],
  bookmark: ["shuqian", "sq", "wangyeshuqian"],
  code: ["\u7A0B\u5F0F\u7801", "daima", "dm", "chengshima"],
  link: ["\u8FDE\u7ED3", "lianjie", "lj"],
  toc: ["mulu", "ml"],
  columns: ["fenlan", "fl", "lianglan", "ll"],
  columns3: ["fenlan", "fl", "sanlan", "sl"],
  date: ["riqi", "rq", "jintian", "jt"],
  equation: ["gongshi", "gs", "hangneigongshi"],
  ai: ["xiezuo", "xz"],
  summarize: ["zongjie", "zj", "zhaiyao", "zy"],
  meeting: ["huiyi", "hy", "suji"],
  todos: ["tiqudaiban"],
  block: ["zidingyi"],
  agent: ["daili", "zhushou"],
  build: ["jianku"]
};
const recentCommands = [];
const literalSlashes = /* @__PURE__ */ new Set();
const slashKey = (p, b) => p.id + "\0" + b.id;
function markLiteralSlash(p, b) {
  const key = slashKey(p, b);
  literalSlashes.delete(key);
  if (literalSlashes.size >= 512) literalSlashes.delete(literalSlashes.values().next().value);
  literalSlashes.add(key);
}
function isLiteralSlash(e, p, b, text) {
  if (!literalSlashes.size) return false;
  const key = slashKey(p, b);
  if (!literalSlashes.has(key)) return false;
  const fresh = text.length === 1 && e.data === text && (e.type === "compositionend" || e.inputType?.startsWith("insert"));
  if (/^[/／]/.test(text) && !fresh) return true;
  literalSlashes.delete(key);
  return false;
}
function rememberCommand(id) {
  const at = recentCommands.indexOf(id);
  if (at >= 0) recentCommands.splice(at, 1);
  recentCommands.unshift(id);
  recentCommands.length = Math.min(recentCommands.length, 4);
}
function slashChoices(filter, extras = [], allowStructure = true, recent = []) {
  const choices = [...builtins, ...extras].filter((c) => allowStructure || !structureCommand(c.id));
  const q = commandQuery(filter);
  if (q) {
    const rank = (c) => {
      if (q === "ai") return c.group === "ai" ? c.id === "ai" ? 0 : 1 : 4;
      const names = [c.id, c.zh, c.en, c.shortcut || ""].map(commandTerm);
      if (names.includes(q)) return 0;
      if (names.some((name) => name.startsWith(q))) return 1;
      if (names.some((name) => name.includes(q))) return 2;
      if (c.aliases.split(/\s+/).some((word) => commandTerm(word).includes(q))) return 3;
      return commandPrefixes[c.id]?.some((word) => word.startsWith(q)) ? 3 : 4;
    };
    const rows = choices.map((c) => ({ c, rank: rank(c) })).filter((row) => row.rank < 4).sort((a, b) => a.rank - b.rank).map((row) => row.c);
    return rows.length ? [{ group: "matches", rows }] : [];
  }
  const lookup = new Map(choices.map((c) => [c.id, c]));
  const suggested = [];
  for (const id of /* @__PURE__ */ new Set([...recent, "meeting", "bookmark", "h2", "page", "todo", "table", "bullet"])) {
    const c = lookup.get(id);
    if (c) suggested.push(c);
    if (suggested.length === 4) break;
  }
  return Object.keys(slashGroups).map((group) => ({
    group,
    rows: group === "suggestions" ? suggested : choices.filter((c) => c.group === group)
  })).filter((g) => g.rows.length);
}
function bindCommandSearch(field2, update, keyboard) {
  field2.addEventListener("input", (e) => {
    if (!e.isComposing) update(field2.value);
  });
  field2.addEventListener("compositionend", () => update(field2.value));
  field2.addEventListener("keydown", keyboard);
}
function guardSlashAccept(key) {
  const clear = () => {
    window.removeEventListener("keydown", guard, true);
    window.removeEventListener("keyup", release, true);
    window.removeEventListener("blur", clear);
  };
  const release = (e) => {
    if (e.key === key) clear();
  };
  const guard = (e) => {
    if (e.key !== key) return;
    if (!e.repeat) return clear();
    if (!e.isComposing && e.keyCode !== 229 && !isComposingInput(e.target)) stop(e);
  };
  window.addEventListener("keydown", guard, true);
  window.addEventListener("keyup", release, true);
  window.addEventListener("blur", clear);
}
function slashAnchor(el) {
  const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
  if (!text?.textContent) return;
  const range = document.createRange();
  range.setStart(text, 0);
  range.setEnd(text, 1);
  const rect = range.getBoundingClientRect();
  if (rect.height) return rect;
}
function slashMenu(p, b, target, filter = "", fromTyping = false) {
  if (fromTyping && slash?.el === target && slash.update && slash.box.isConnected) {
    slash.update(filter);
    return;
  }
  const lookup = fromTyping ? null : input("", L("\u8F93\u5165\u4EE5\u641C\u7D22", "Type to search"), null, { autocomplete: "off" });
  const field2 = lookup || target;
  const extras = (S.team?.slash(p, b, fromTyping) ?? []).filter((c) => c.id !== "equation" || richTypes.includes(b.type) && b.type !== "code");
  const choices = (value) => slashChoices(value, extras, canEditStructure(p), recentCommands);
  const list = h("div", { id: "block-choices", class: "slash-items", role: "listbox", "aria-label": L("\u63D2\u5165\u533A\u5757", "Insert block") });
  const close = () => {
    dismiss("escape");
    if (fromTyping && target.isConnected) target.focus({ preventScroll: true });
  };
  const footer = btn(null, [span("", L("\u5173\u95ED\u83DC\u5355", "Close menu")), grow(), span("slash-key", "esc")], close, "slash-close");
  let box, query = filter, buttons = [], active = null;
  const fade = () => list.classList.toggle("has-more", list.scrollTop + list.clientHeight + 1 < list.scrollHeight);
  const sizeWatch = typeof ResizeObserver === "function" ? new ResizeObserver(fade) : null;
  list.onscroll = fade;
  function activate(node, scroll = false) {
    if (!node || node === active) return;
    active?.classList.remove("current");
    active?.setAttribute("aria-selected", "false");
    active = node;
    active.classList.add("current");
    active.setAttribute("aria-selected", "true");
    field2.setAttribute("aria-activedescendant", active.id);
    if (scroll) active.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  const live = () => box && box === document.querySelector("#pop > .slash-menu");
  const leftQuery = () => fromTyping && document.activeElement === target && (!getSelection()?.isCollapsed || offsetOf(target) !== target.textContent.length);
  function checkSelection() {
    if (live() && !isComposingInput(target) && leftQuery()) dismiss();
  }
  function checkFocus(e) {
    if (live() && !target.contains(e.target) && !box.contains(e.target)) dismiss();
  }
  function execute(c, chosen) {
    if (!live() || !list.contains(chosen) || isComposingInput(field2)) return;
    dismiss();
    if (!target.isConnected || !blockEditable(p, b) || leftQuery()) return;
    if (fromTyping && (!/^[\/／]/.test(target.textContent) || target.textContent.slice(1) !== query)) return;
    if (fromTyping) markLiteralSlash(p, b);
    const onInserted = () => {
      if (fromTyping) literalSlashes.delete(slashKey(p, b));
      rememberCommand(c.id);
    };
    if (c.run) return c.run(onInserted);
    const opts = { replace: fromTyping, below: !fromTyping && !!plain(b.html), onInserted };
    if (fromTyping) opts.source = { type: b.type, html: b.html };
    if (c.id === "chart") opts.chart = chartTypeForQuery(query);
    insertKind(p, b, c.id, opts);
  }
  function populate(groups) {
    const nodes2 = document.createDocumentFragment();
    const destination = groups.some((g) => g.rows.some((c) => c.id === "columns" || c.id === "columns3")) ? columnPlacement(p.blocks, b) : null;
    const locationHint = !destination ? "" : destination.kind === "columns" ? L("\u5728\u5F53\u524D\u5206\u680F\u4E0B\u65B9", "Below these columns") : destination.kind === "tree" ? L("\u5728\u6574\u7EC4\u5185\u5BB9\u4E0B\u65B9", "Below this group") : L("\u5728\u5F53\u524D\u5757\u4E0B\u65B9", "Below this block");
    buttons = [];
    active = null;
    field2.removeAttribute("aria-activedescendant");
    for (const { group, rows } of groups) {
      const title2 = group === "matches" ? "" : L(...slashGroups[group]);
      const section = h("div", { class: "slash-group", role: "group", "data-group": group, "aria-label": title2 || null });
      if (title2) section.append(label(title2));
      for (const c of rows) {
        const name = c.id === "meeting" && group === "suggestions" ? L("\u901F\u8BB0\u5458", "Meeting notes") : L(c.zh, c.en);
        const glyph = icon(c.icon, 18);
        glyph.classList.add("block-type-icon");
        const where = locationHint && (c.id === "columns" || c.id === "columns3") ? span("slash-location truncate", locationHint) : null;
        const suffix = where || (c.shortcut ? span("slash-key", c.shortcut) : null);
        const choice = item(glyph, name, (_e, node) => execute(c, node), suffix, "slash-item keep");
        choice.dataset.command = c.id;
        choice.id = "block-choice-" + buttons.length;
        if (where) {
          where.id = choice.id + "-destination";
          choice.setAttribute("aria-describedby", where.id);
        }
        choice.setAttribute("role", "option");
        choice.setAttribute("aria-selected", "false");
        choice.tabIndex = -1;
        buttons.push(choice);
        section.append(choice);
      }
      nodes2.append(section);
    }
    if (!buttons.length) nodes2.append(div("slash-empty", L("\u6CA1\u6709\u5339\u914D\u7684\u533A\u5757", "No matching blocks")));
    list.replaceChildren(nodes2);
    list.scrollTop = 0;
    activate(buttons[0]);
  }
  function hint() {
    if (fromTyping && !query && /^[\/／]$/.test(target.textContent)) target.dataset.slashHint = L("\u8F93\u5165\u4EE5\u641C\u7D22", "Type to search");
    else delete target.dataset.slashHint;
  }
  function update(value) {
    if (value === query) {
      hint();
      return;
    }
    query = value;
    const groups = choices(value);
    if (!groups.length && fromTyping) {
      dismiss();
      return;
    }
    hint();
    populate(groups);
    box.reposition();
    fade();
  }
  function keyboard(e) {
    if (!live() || e.isComposing || e.keyCode === 229) return false;
    if (leftQuery()) {
      dismiss();
      return false;
    }
    if (e.key === "Escape") {
      stop(e);
      close();
      return true;
    }
    if (!buttons.length) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      stop(e);
      const next = (buttons.indexOf(active) + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
      activate(buttons[next], true);
    } else if (e.key === "Enter" || e.key === "Tab" && fromTyping && !e.shiftKey) {
      stop(e);
      if (!e.repeat && active) {
        guardSlashAccept(e.key);
        active.click();
      }
    } else return false;
    return true;
  }
  const initial = choices(query);
  if (!initial.length && fromTyping) {
    dismiss();
    return;
  }
  const nodes = [];
  if (lookup) {
    nodes.push(div("slash-search", icon("search", 17), lookup));
    bindCommandSearch(lookup, update, keyboard);
  }
  nodes.push(list, footer);
  list.onpointermove = (e) => {
    if (e.pointerType !== "touch") activate(e.target.closest(".slash-item"));
  };
  for (const el of [list, footer]) el.onmousedown = (e) => {
    if (e.target.closest("button")) e.preventDefault();
  };
  populate(initial);
  box = pop(target, nodes, {
    sheet: !fromTyping,
    cls: "slash-menu",
    width: 326,
    focus: lookup,
    arrows: false,
    vertical: true,
    minVertical: fromTyping ? 126 : 170,
    anchorRect: fromTyping ? () => slashAnchor(target) : void 0,
    close: (reason) => {
      if (reason === "escape" && (fromTyping || /^[\/／]/.test(plain(b.html)))) markLiteralSlash(p, b);
      document.removeEventListener("focusin", checkFocus, true);
      document.removeEventListener("selectionchange", checkSelection);
      sizeWatch?.disconnect();
      delete target.dataset.slashHint;
      field2.removeAttribute("aria-activedescendant");
      field2.removeAttribute("aria-controls");
      if (slash?.box === box) slash = null;
    }
  });
  document.addEventListener("focusin", checkFocus, true);
  if (fromTyping) document.addEventListener("selectionchange", checkSelection);
  sizeWatch?.observe(list);
  fade();
  box.setAttribute("aria-label", L("\u63D2\u5165\u533A\u5757", "Insert block"));
  field2.setAttribute("aria-controls", list.id);
  if (active) field2.setAttribute("aria-activedescendant", active.id);
  hint();
  if (fromTyping) slash = { el: target, box, keyboard, update };
}
function mention(p, b, el, match) {
  const q = match[1].toLowerCase();
  const targets = pages(S.doc).filter((t) => t.id !== p.id && title(t).toLowerCase().includes(q)).slice(0, 16);
  const extra = S.team?.mentionItems(p, q, (who) => {
    if (!el.isConnected || !range.startContainer.isConnected) return;
    el.focus();
    if (who.id) {
      wrapRange(el, range, "span", { "data-person": who.id, class: "bl-user-mention", contenteditable: "false" }, "@" + who.name);
      document.execCommand("insertText", false, " ");
    } else {
      restoreRange(range);
      document.execCommand("delete");
      who.run();
    }
  }) || [];
  if (!targets.length && !extra.length) {
    dismiss();
    return;
  }
  const range = saveRange();
  if (!range || range.startContainer.nodeType !== 3 || range.startOffset < match[0].length) return;
  range.setStart(range.startContainer, range.startOffset - match[0].length);
  const list = targets.map((dest) => item(pageIcon(dest), title(dest), () => {
    el.focus();
    wrapRange(el, range, "a", { href: locationFor(dest), "data-ref": dest.id, class: "mention" }, title(dest));
    document.execCommand("insertText", false, " ");
  }));
  const box = pop(pos(range), [extra, targets.length ? label(L("\u63D0\u53CA\u9875\u9762", "Mention a page")) : null, list], { width: 310, close: () => {
    slash = null;
  }, arrows: false });
  $(".item", box)?.classList.add("current");
  slash = { el, box };
}
function commandKeys(e, el) {
  if (!slash || slash.el !== el || !hasPop()) return false;
  if (slash.keyboard) return slash.keyboard(e);
  const items = $$(".item", slash.box), chosen = $(".current", slash.box) || items[0];
  if (["ArrowDown", "ArrowUp"].includes(e.key)) {
    stop(e);
    const i = items.indexOf(chosen);
    chosen?.classList.remove("current");
    const next = items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length];
    next?.classList.add("current");
    next?.scrollIntoView({ block: "nearest" });
  } else if (["Enter", "Tab"].includes(e.key) && chosen) {
    stop(e);
    chosen.click();
  } else if (e.key === "Escape") {
    stop(e);
    dismiss("escape");
  } else return false;
  return true;
}
function singleHeading(text) {
  const match = typeof text === "string" && /^(#{1,3})[ \t]+(\S[^\n\r]*)$/.exec(text);
  return match ? { type: "h" + match[1].length, title: match[2] } : null;
}
function editInput(e, p, b, el) {
  if (el.dataset.slashHint) delete el.dataset.slashHint;
  const marks = typingMarks(el);
  const html = cleanHTML(el.innerHTML);
  const heading = !e.isComposing && e.inputType === "insertText" && b.type === "text" && !b.html && e.data === el.textContent && !el.children.length && singleHeading(e.data);
  if (heading) {
    change(title(p), () => {
      b.type = heading.type;
      b.html = textHTML(heading.title);
    }, true, p, "", "page");
    focusBlock(p, b);
    return;
  }
  if (e.type !== "compositionend" || html !== b.html) typing(p, b.id, () => {
    if (p.notionLayout && b.type === "text" && !b.mediaCaption) {
      const prior = p.blocks[p.blocks.indexOf(b) - 1];
      if (importedCaption(prior, b) === "paragraph") {
        prior.caption = "";
        b.mediaCaption = true;
      }
    }
    b.html = html;
  }, "page", marks);
  if (e.isComposing || b.type === "code" || e.type === "compositionend" && el !== document.activeElement) return;
  if (S.team?.onText(p, b, el)) return;
  const text = el.textContent || "", at = offsetOf(el);
  if (!isLiteralSlash(e, p, b, text) && at === text.length && /^[/／][^/／\n]{0,25}$/.test(text)) {
    slashMenu(p, b, el, text.slice(1), true);
    return;
  }
  const match = text.slice(0, at).match(/[@＠]([^@＠\s]{0,36})$/);
  if (match) {
    mention(p, b, el, match);
    return;
  }
  if (slash?.el === el) dismiss();
  if (at === text.length && b.type === "text" && ["---", "```"].includes(text)) {
    e?.preventDefault?.();
    insertKind(p, b, text === "---" ? "divider" : "code", { replace: true });
    return;
  }
  if (at === text.length && e.inputType === "insertText" && /[*~`]$/.test(text) && getSelection()?.anchorNode?.nodeType === 3) {
    const token = text.match(/(\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|`([^`\n]+)`|(?<!\*)\*([^*\s](?:[^*\n]*[^*\s])?)\*)$/);
    if (token) {
      const r = saveRange();
      if (r && r.startOffset >= token[0].length) {
        const tag = token[2] ? "strong" : token[3] ? "s" : token[4] ? "code" : "em";
        r.setStart(r.startContainer, r.startOffset - token[0].length);
        wrapRange(el, r, tag, {}, token[2] || token[3] || token[4] || token[5]);
      }
    }
  }
}
function indentBlocks(p, b, direction) {
  if (!canEditBlockTree(p, [b])) return;
  const run = subtree(p, b);
  change(title(p), () => indentTrees(p.blocks, run, direction), true, p);
  focusBlock(p, b);
}
function neighbor(p, b, direction) {
  let i = p.blocks.indexOf(b) + direction;
  while (i >= 0 && i < p.blocks.length) {
    const next = p.blocks[i];
    if (element(p, next) && richTypes.includes(next.type)) return next;
    i += direction;
  }
}
function blockKey(e, p, b, el) {
  if (S.team?.onKey(e, p, b, el)) return;
  if (e.isComposing || e.keyCode === 229 || p.locked || commandKeys(e, el)) return;
  const key = e.key, mod = e.metaKey || e.ctrlKey, selection = getSelection();
  const index = p.blocks.indexOf(b), offset = offsetOf(el), text = el.textContent || "";
  const collapsed = selection.isCollapsed;
  if (mod && !e.altKey) {
    const lower = key.toLowerCase();
    if (lower === "a" && !collapsed && selection.toString() === text && text) {
      stop(e);
      S.selectBlocks(p, p.blocks[0], p.blocks.at(-1));
      return;
    }
    if (lower === "d") {
      stop(e);
      duplicateBlock(p, b);
      return;
    }
    if (lower === "k" && !collapsed) {
      stop(e);
      linkPrompt(el, saveRange());
      return;
    }
    if (lower === "e" && !collapsed) {
      stop(e);
      wrapRange(el, saveRange(), "code");
      return;
    }
    if (lower === "s" && e.shiftKey) {
      stop(e);
      document.execCommand("strikeThrough");
      return;
    }
    if (key === "Enter" && ["todo", "toggle"].includes(b.type)) {
      stop(e);
      if (b.type === "toggle") markClosed(p, b);
      else change(title(p), () => b.checked = !b.checked, true, p);
      focusBlock(p, b, offset);
      return;
    }
    if (e.shiftKey && ["ArrowUp", "ArrowDown"].includes(key)) {
      stop(e);
      let moved = false;
      change(title(p), () => {
        moved = shiftBlockSubtree(p.blocks, index, key === "ArrowUp" ? -1 : 1);
      }, true, p);
      if (moved) focusBlock(p, b, offset);
      return;
    }
  }
  if (mod && e.altKey && /^Digit[0-9]$/.test(e.code)) {
    const type = ["text", "h1", "h2", "h3", "todo", "bullet", "number", "toggle", "code", "page"][Number(e.code.at(-1))];
    stop(e);
    if (type === "page") turnIntoPage(p, b);
    else asType(p, b, type);
    return;
  }
  if (key === " " && b.type === "text" && collapsed && offset === text.length) {
    const kind = { "#": "h1", "##": "h2", "###": "h3", "-": "bullet", "*": "bullet", "+": "bullet", "1.": "number", "1)": "number", "[]": "todo", "[ ]": "todo", "[x]": "todo", "[X]": "todo", ">": "toggle", '"': "quote", "|": "quote", "\uFF01": "callout", "!": "callout" }[text];
    if (typeof kind === "string") {
      stop(e);
      change(title(p), () => {
        b.type = kind;
        b.html = "";
        if (kind === "todo") b.checked = text === "[x]" || text === "[X]";
        if (kind === "callout" && !b.emoji) b.emoji = "\u{1F4A1}";
      }, true, p);
      focusBlock(p, b);
      return;
    }
  }
  if (key === "Tab") {
    stop(e);
    if (b.type === "code") document.execCommand("insertText", false, "  ");
    else indentBlocks(p, b, e.shiftKey ? -1 : 1);
    return;
  }
  if (key === "Enter") {
    stop(e);
    if (e.shiftKey || b.type === "code" && !mod) {
      document.execCommand("insertLineBreak");
      return;
    }
    if (!text && ((b.depth || 0) > 0 || [...lists, "quote", "toggle", "callout"].includes(b.type))) {
      if (b.depth) indentBlocks(p, b, -1);
      else asType(p, b, "text");
      return;
    }
    const [before, after] = splitAt(el);
    const nested = b.type === "toggle" && !b.closed && (b.depth || 0) < 8;
    const next = block(lists.includes(b.type) ? b.type : "text", "", { html: after, depth: (b.depth || 0) + Number(nested) });
    if (b.columns) {
      next.columns = b.columns;
      next.side = b.side;
    }
    const at = b.type === "toggle" && b.closed ? index + subtree(p, b).length : index + 1;
    change(title(p), () => {
      b.html = before;
      if (!before && after && /^h[123]$/.test(b.type)) {
        next.type = b.type;
        b.type = "text";
      }
      p.blocks.splice(at, 0, next);
    }, true, p);
    focusBlock(p, next, 0);
    return;
  }
  if (key === "Backspace" && collapsed && offset === 0 && !mod && !e.altKey) {
    if (el.innerHTML.includes("<br>") && text.length && selection.anchorNode !== el.firstChild && selection.anchorNode !== el) return;
    stop(e);
    if (b.type !== "text") {
      asType(p, b, "text");
      return;
    }
    if (b.depth) {
      indentBlocks(p, b, -1);
      return;
    }
    const prev = p.blocks[index - 1];
    if (prev && canMergeBlocks(prev, b, richTypes) && element(p, prev)) {
      const old = plain(prev.html).length;
      change(title(p), () => {
        prev.html += b.html;
        p.blocks.splice(index, 1);
        normalizeColumnGroups(p.blocks);
      }, true, p);
      focusBlock(p, prev, old);
    } else if (prev && !text && blockSubtreeEnd(p.blocks, index) === index + 1 && (!b.columns || p.blocks.some((x) => x !== b && x.columns === b.columns && (x.side || 0) === (b.side || 0)))) {
      removeBlock(p, b);
    } else if (!prev) caret($('[data-doc="' + p.id + '"] .page-title'));
    return;
  }
  if (key === "Delete" && collapsed && offset === text.length && !mod) {
    const next = p.blocks[index + 1];
    if (next && canMergeBlocks(b, next, richTypes) && element(p, next)) {
      stop(e);
      change(title(p), () => {
        if (next.type === "toggle" && next.closed) {
          for (const child of subtree(p, next).slice(1)) child.depth = Math.max(0, (child.depth || 0) - 1);
        }
        b.html += next.html;
        p.blocks.splice(index + 1, 1);
        normalizeColumnGroups(p.blocks);
      }, true, p);
      focusBlock(p, b, offset);
    }
    return;
  }
  if (!mod && !e.shiftKey && !e.altKey && collapsed && ["ArrowUp", "ArrowDown", "ArrowRight", "ArrowLeft"].includes(key)) {
    const down = key === "ArrowDown" || key === "ArrowRight", side = key === "ArrowLeft" || key === "ArrowRight";
    const range = saveRange(), rect = range && pos(range), outer = pos(el);
    if (side && (down ? offset < text.length : offset > 0)) return;
    if (!side && rect?.height && (down ? outer.bottom - rect.bottom : rect.top - outer.top) > parseFloat(getComputedStyle(el).lineHeight) * 0.82) return;
    const next = neighbor(p, b, down ? 1 : -1);
    if (next) {
      stop(e);
      focusBlock(p, next, side ? down ? 0 : "end" : Math.min(offset, plain(next.html).length));
    } else if (!down && !index) {
      stop(e);
      caret($('[data-doc="' + p.id + '"] .page-title'), "end");
    }
    return;
  }
  if (key === "Escape") {
    stop(e);
    S.selectBlocks(p, b);
  }
}
function pasteBlock(e, p, b, el) {
  if (p.locked) return;
  stop(e);
  const clip = e.clipboardData;
  if (clip.files?.length) {
    insertMedia(p, p.blocks.indexOf(b), [...clip.files]);
    return;
  }
  const markdown = clip.getData("text/markdown");
  const text = clip.getData("text/plain") || markdown || "", pastedHTML = clip.getData("text/html");
  const html = /data-bl-private=/i.test(pastedHTML) ? copiedHTML(pastedHTML, true) : pastedHTML;
  if (b.type === "code") {
    document.execCommand("insertText", false, text);
    return;
  }
  const copied = readBlockClipboard(clip, p);
  if (copied) {
    const [before2, after2] = splitAt(el);
    const toggle2 = b.type === "toggle";
    const base = (b.depth || 0) + Number(toggle2 && !b.closed);
    const retained = !toggle2 && !before2 && after2 ? after2 : before2;
    const markers = (html2) => html2?.match(/data-bl-private=/gi)?.length || 0;
    if (markers(b.html) !== markers(retained)) return toast(L("\u8BF7\u5728\u53D7\u4FDD\u62A4\u7684\u5F15\u7528\u540E\u7C98\u8D34", "Paste after the protected reference"));
    const leafEmpty = !toggle2 && b.type === "text" && !before2 && !after2 && subtree(p, b).length === 1;
    const keepGrid = leafEmpty && !b.columns && base === 0;
    for (const x of copied) {
      if (!keepGrid) {
        delete x.columns;
        delete x.side;
        delete x.columnRatio;
        delete x.columnCount;
      }
      x.depth = clamp(base + (x.depth || 0), 0, 8);
      if (b.columns) {
        x.columns = b.columns;
        x.side = b.side;
      }
    }
    const tail = after2 ? block("text", "", { html: after2, depth: base, ...b.columns ? { columns: b.columns, side: b.side } : {} }) : null;
    change(title(p), () => {
      const idx = p.blocks.indexOf(b);
      if (idx < 0) return;
      if (leafEmpty) {
        p.blocks.splice(idx, 1, ...copied);
      } else if (toggle2) {
        b.html = before2;
        const at2 = b.closed ? idx + subtree(p, b).length : idx + 1;
        p.blocks.splice(at2, 0, ...copied, ...tail ? [tail] : []);
      } else if (!before2 && after2) {
        b.html = after2;
        p.blocks.splice(idx, 0, ...copied);
      } else {
        b.html = before2;
        const at2 = idx + subtree(p, b).length;
        p.blocks.splice(at2, 0, ...copied, ...tail ? [tail] : []);
      }
      normalizeColumnGroups(p.blocks);
    }, true, p);
    const last2 = tail || copied.at(-1);
    if (last2) focusBlock(p, last2, richTypes.includes(last2.type) ? tail ? 0 : "end" : 0);
    return;
  }
  let pastedTable;
  if (!el.textContent && text.includes("	") && (text.includes("\n") || /<table[\s>]/i.test(html))) {
    try {
      const cells = parseDelimited(text, "	").map((r) => r.map(textHTML));
      const n = cells.reduce((max, r) => Math.max(max, r.length), 0);
      if (n > 1 && cells.length) {
        for (const r of cells) while (r.length < n) r.push("");
        pastedTable = block("table", "", { cells, widths: Array(n).fill(clamp(Math.floor(690 / n), 120, 260)), header: true });
        if (b.type !== "toggle") {
          putBlock(p, b, pastedTable, { replace: true });
          return;
        }
      }
    } catch {
    }
  }
  const url = /^https?:\/\/[^\s]+$/i.test(text) && safeURL(text);
  if (url) {
    const sel = saveRange();
    if (!sel) return;
    if (!sel.collapsed) {
      wrapRange(el, sel, "a", { href: url, target: "_blank", rel: "noopener noreferrer" });
      return;
    }
    const startEmpty = !el.textContent && b.type !== "toggle";
    wrapRange(el, sel, "a", { href: url, target: "_blank", rel: "noopener noreferrer" }, text);
    if (startEmpty) {
      const kind = embedURL(url) ? "video" : mediaKind({ url });
      pop(el, [
        label(L("\u7C98\u8D34\u4E3A", "Paste as")),
        item("link", L("\u7F51\u5740", "URL"), () => {
        }),
        item("book", L("\u521B\u5EFA\u4E66\u7B7E", "Create bookmark"), () => insertKind(p, b, "bookmark", { replace: true, url })),
        kind !== "file" && url.startsWith("https:") ? item(kind, L("\u5D4C\u5165\u5A92\u4F53", "Embed media"), () => insertKind(p, b, kind, { replace: true, media: linkMedia(url, kind) })) : null
      ]);
    }
    return;
  }
  const toggleMarkdown = b.type === "toggle" && !el.textContent && /^(?:#{1,6}\s+|[-*+]\s+|>\s?|```|(?:-{3,}|\*{3,})$)/.test(text);
  if (!pastedTable && !toggleMarkdown && !text.includes("\n") && !text.includes("\r")) {
    const heading = b.type === "text" && !el.textContent && singleHeading(text);
    if (heading && (!html || cleanHTML(html) === textHTML(text))) {
      change(title(p), () => {
        b.type = heading.type;
        b.html = inlineMarkdown(heading.title);
      }, true, p, "", "page");
      focusBlock(p, b);
    } else if (html) {
      insertRich(html);
      if (S.team && html.includes("data-bl-equation")) S.team.paintMath(el);
    } else if (!el.textContent && /^(#{1,3} |[-*] |>\s|```|!\[[^\]]*\]\(https:\/\/)/.test(text)) {
      const entries = parseMarkdown(text);
      if (entries[0]) putBlock(p, b, entries[0], { replace: true });
    } else document.execCommand("insertText", false, text);
    return;
  }
  const [before, after] = splitAt(el);
  const parsed = pastedTable ? [pastedTable] : parseMarkdown(markdown || text, markdown ? "markdown" : "paste");
  if (!parsed.length) return;
  const blocks = splicePastedBlocks(b, before, after, parsed, richTypes);
  change(title(p), () => {
    const idx = p.blocks.indexOf(b);
    if (b.type === "toggle" && b.closed && blocks.length > 1) {
      const runLen = subtree(p, b).length;
      p.blocks = p.blocks.slice(0, idx).concat(blocks[0], p.blocks.slice(idx + 1, idx + runLen), blocks.slice(1), p.blocks.slice(idx + runLen));
    } else {
      p.blocks = p.blocks.slice(0, idx).concat(blocks, p.blocks.slice(idx + 1));
    }
  }, true, p);
  const last = blocks.at(-1);
  const at = after ? Math.max(0, plain(last.html).length - plain(after).length) : "end";
  focusBlock(p, last, richTypes.includes(last.type) ? at : 0);
}
function editable(p, b, first = false) {
  const placeholder = placeholders[b.type] ? L(...placeholders[b.type]) : L("\u8F93\u5165\u300C/\u300D\u4F7F\u7528\u547D\u4EE4", "Type \u2018/\u2019 for commands");
  const el = fillRich(h("div", {
    class: "rich" + (first ? " first" : "") + (b.checked && b.type === "todo" ? " done" : ""),
    contenteditable: !p.locked,
    role: "textbox",
    "aria-multiline": "true",
    "aria-label": placeholder,
    "data-placeholder": p.locked ? "" : placeholder,
    spellcheck: b.type !== "code",
    dir: "auto",
    oncompositionstart: () => {
      delete el.dataset.slashHint;
    },
    oninput: (e) => editInput(e, p, b, el),
    oncompositionend: (e) => {
      if (el.isConnected) editInput(e, p, b, el);
    },
    onkeydown: (e) => blockKey(e, p, b, el),
    onpaste: (e) => pasteBlock(e, p, b, el),
    onblur: () => {
      if (!el.textContent && el.innerHTML === "<br>") el.replaceChildren();
    }
  }), b.html);
  return el;
}
const readingToggles = /* @__PURE__ */ new WeakMap();
const readingOnly = (p) => p.locked || S.team && !S.team.canEdit(p);
function toggleClosed(p, b) {
  if (S.team?.commentReveals?.has(b)) return false;
  if (readingOnly(p)) return readingToggles.get(b) ?? !!b.closed;
  readingToggles.delete(b);
  return !!b.closed;
}
function markClosed(p, b, trigger) {
  if (trigger && !trigger.isConnected || S.doc.pages[p.id] !== p || !p.blocks.includes(b) || S.team && S.team.role(p) < 1) return;
  const host = trigger?.closest("#peek,#scroll") || document;
  const refocus = (readingOnly(p) || S.team?.commentReveals?.has(b)) && trigger === document.activeElement;
  const opened = toggleClosed(p, b);
  if (S.team?.commentReveals?.delete(b)) {
    S.render();
    S.team.repaintQuotes?.();
  } else if (readingOnly(p)) {
    readingToggles.set(b, !opened);
    S.render();
  } else change(title(p), () => b.closed = !opened, true, p);
  const marker = $('[data-doc="' + CSS.escape(p.id) + '"] .block[data-bid="' + CSS.escape(b.id) + '"] .toggle-marker', host);
  if (refocus && document.activeElement === document.body && S.doc.pages[p.id] === p && (!S.team || S.team.role(p) >= 1))
    marker?.focus({ preventScroll: true });
  const svg = marker?.querySelector("svg");
  if (svg) animateUI(svg, [{ rotate: opened ? "-90deg" : "90deg" }, { rotate: "0deg" }], 170);
}
function renderRich(p, b, i, num) {
  const el = editable(p, b, !i && p.blocks.length === 1);
  if (b.type === "todo") {
    const box = checkbox(b.checked, (yes) => {
      if (p.locked) return;
      change(title(p), () => {
        b.checked = yes;
        el.classList.toggle("done", yes);
      }, false, p);
    }, L("\u5B8C\u6210\u5F85\u529E", "Complete to-do"));
    box.disabled = !!p.locked;
    return div("rich-wrap", span("marker", box), el);
  }
  if (b.type === "bullet") return div("rich-wrap", span("marker bullet-marker", icon(["bullet", "bulletRing", "bulletSquare"][(b.depth || 0) % 3], 16)), el);
  if (b.type === "number") return div("rich-wrap", span("marker number-marker", num + "."), el);
  if (b.type === "toggle") {
    const closed = toggleClosed(p, b);
    const marker = btn(closed ? "right" : "down", null, (_, t) => markClosed(p, b, t), "marker toggle-marker", L("\u6298\u53E0\u6216\u5C55\u5F00", "Toggle"), 15);
    marker.setAttribute("aria-expanded", String(!closed));
    return div("rich-wrap", marker, el);
  }
  if (b.type === "callout") return div("callout-wrap", btn(null, b.emoji === "\u2726" && (b.aiSpec || b.agentId) ? icon("sparkles", 18) : b.emoji || icon("bulb", 18), (e, t) => {
    if (!p.locked) emojiPicker(t, (x) => change(title(p), () => b.emoji = x, true, p));
  }, "callout-icon"), el);
  if (b.type === "code") {
    const lang = btn(null, [span("truncate", b.language || "Plain text"), icon("down", 12)], (e, t) => !p.locked && pop(t, ["Plain text", "JavaScript", "TypeScript", "Python", "SQL", "Shell", "JSON", "HTML", "CSS", "Go", "Java", "C", "C++", "Rust", "Markdown", "Formula"].map((name) => item("code", name, () => change(title(p), () => b.language = name, true, p)))), "btn small subtle code-lang");
    const wrapBtn = btn("wrap", L("\u6362\u884C", "Wrap"), () => {
      if (!p.locked) change(title(p), () => b.noWrap = !b.noWrap, true, p);
    }, "btn small subtle" + (b.noWrap ? "" : " active"));
    wrapBtn.setAttribute("aria-pressed", String(!b.noWrap));
    const copyBtn = btn("duplicate", L("\u590D\u5236", "Copy"), (_e, t) => {
      copyText(plain(b.html));
      flashCopied(t);
    }, "btn small subtle code-copy");
    return div("code-block", div("code-head", lang, grow(), wrapBtn, copyBtn), div(b.noWrap ? "raw-code" : "", el));
  }
  return el;
}
function dragBlock(p, b, el, grip) {
  if (grip) {
    grip.draggable = true;
    touchMove(grip, el, "block", () => {
      dismiss();
      S.drag = { type: "block", page: p.id, id: b.id };
    }, () => S.drag = null, ".block[data-bid]", (t) => blockMenu(p, b, t));
    grip.ondragstart = (e) => {
      e.stopPropagation();
      dismiss();
      const drag = S.drag = { type: "block", page: p.id, id: b.id };
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", plain(b.html) || b.type);
      e.dataTransfer.setDragImage(el, 12, 10);
      requestAnimationFrame(() => {
        if (S.drag === drag && el.isConnected) el.classList.add("drag-source");
      });
    };
    grip.ondragend = () => {
      S.drag = null;
      el.classList.remove("drag-source");
      $$(".drop-before,.drop-after,.drop-left,.drop-right").forEach((n) => n.classList.remove("drop-before", "drop-after", "drop-left", "drop-right"));
    };
  }
  if (p.database) return;
  const clear = () => markEdge(el);
  el.ondragover = (e) => {
    const file = e.dataTransfer.types.includes("Files");
    if (!file && (S.drag?.type !== "block" || S.drag.page !== p.id || S.drag.id === b.id)) return;
    stop(e);
    const r = pos(el);
    const side = !file && !b.columns && b.type !== "database" && (e.clientX < r.left + 26 ? "left" : e.clientX > r.right - 30 ? "right" : "");
    markEdge(el, side || (e.clientY < r.top + r.height / 2 ? "before" : "after"));
    e.dataTransfer.dropEffect = file ? "copy" : "move";
  };
  el.ondragleave = (e) => {
    if (!el.contains(e.relatedTarget)) clear();
  };
  el.ondrop = (e) => {
    const before = el.classList.contains("drop-before"), side = el.classList.contains("drop-left") ? "left" : el.classList.contains("drop-right") ? "right" : "";
    clear();
    if (e.dataTransfer?.files.length) {
      stop(e);
      insertMedia(p, p.blocks.indexOf(b), [...e.dataTransfer.files], { before });
      return;
    }
    if (S.drag?.type !== "block" || p.id !== S.drag.page) return;
    stop(e);
    const source = byId(p, S.drag.id);
    S.drag = null;
    if (!source || !blockEditable(p, b)) return;
    const items = subtree(p, source);
    if (items.includes(b)) return;
    const shift = (b.depth || 0) - (source.depth || 0);
    if (items.some((x) => (x.depth || 0) + shift > 8)) {
      toast(L("\u6B64\u5904\u7F29\u8FDB\u8FC7\u6DF1\uFF0C\u5DF2\u4FDD\u7559\u539F\u4F4D\u7F6E", "Too deeply nested. Blocks left in place."));
      return;
    }
    change(title(p), () => {
      const ratios = /* @__PURE__ */ new Map();
      for (const x of p.blocks) if (x.columns && Number.isFinite(x.columnRatio) && !ratios.has(x.columns)) ratios.set(x.columns, x.columnRatio);
      p.blocks.splice(p.blocks.indexOf(source), items.length);
      const targetRun = subtree(p, b);
      const group = side ? uid() : b.columns;
      if (side) {
        for (const t of targetRun) {
          t.columns = group;
          t.side = side === "left" ? 1 : 0;
        }
      }
      for (const x of items) {
        x.depth = (x.depth || 0) + shift;
        delete x.columnRatio;
        if (group) {
          x.columns = group;
          x.side = side ? 1 - b.side : b.side;
        } else {
          delete x.columns;
          delete x.side;
        }
      }
      const targetIdx = p.blocks.indexOf(b);
      const insertAt = side ? side === "right" ? targetIdx + targetRun.length : targetIdx : before ? targetIdx : targetIdx + targetRun.length;
      p.blocks = p.blocks.slice(0, insertAt).concat(items, p.blocks.slice(insertAt));
      normalizeColumnGroups(p.blocks, ratios);
    }, true, p);
  };
}
function blockContents(p, b, i, num) {
  if (richTypes.includes(b.type)) return renderRich(p, b, i, num);
  if (b.type === "divider") return div("divider-block", h("hr"));
  if (b.type === "table") return simpleTable(p, b, !!readingOnly(p));
  if (b.type === "database") return S.database(p, b);
  if (mediaTypes.includes(b.type)) return mediaBlock(p, b, p.locked);
  if (["page", "link"].includes(b.type)) {
    const dest = S.doc.pages[b.page];
    if (!dest || trashed(S.doc, dest)) return b.type === "page" ? null : span("muted", L("\u9875\u9762\u5DF2\u79FB\u9664", "Page removed"));
    const link = btn(pageIcon(dest, 20), [span("page-link-name", title(dest)), b.type === "link" ? icon("arrowUpRight", 14) : null], () => S.navigate(dest), "page-link");
    link.oncontextmenu = (e) => {
      stop(e);
      S.pageMenu(dest, e, true);
    };
    return link;
  }
  if (b.type === "bookmark") {
    const url = safeURL(b.url);
    const link = h(
      "a",
      { class: "bookmark", href: url || null, target: "_blank", rel: "noopener noreferrer" },
      icon("link", 21),
      div("grow", div("truncate bookmark-title", b.name || url), div("truncate muted", url)),
      icon("external", 16)
    );
    if (!p.locked) link.oncontextmenu = (e) => {
      stop(e);
      promptText(L("\u4E66\u7B7E\u540D\u79F0", "Bookmark name"), b.name || "", (v) => change(title(p), () => b.name = v, true, p));
    };
    return link;
  }
  if (b.type === "toc") {
    const heads = p.blocks.filter((x) => /^h[123]$/.test(x.type) && x.html);
    return div("toc", heads.length ? heads.map((x) => h("button", { class: "toc-row", style: { paddingLeft: 12 * (Number(x.type.at(-1)) - 1) + "px" }, onclick: () => jumpTo(p, x.id) }, plain(x.html))) : span("muted", L("\u9875\u9762\u6807\u9898\u4F1A\u81EA\u52A8\u663E\u793A\u5728\u8FD9\u91CC", "Headings will appear here")));
  }
  return fillRich(div("rich"), b.html);
}
function renderBlock(p, b, i, num) {
  const body = blockContents(p, b, i, num);
  if (!body) return null;
  const el = h("div", {
    class: "block b-" + b.type + (colors.includes(b.color) ? " color-" + b.color + (b.bg ? " bg-mark" : " fg-mark") : ""),
    "data-bid": b.id,
    style: { "--indent": (b.depth || 0) * 25 + "px" }
  });
  el.style.setProperty("--indent", (b.depth || 0) * 25 + "px");
  if (b.mediaCaption || p.notionLayout && importedCaption(p.blocks[i - 1], b) === "paragraph") el.classList.add("media-caption");
  if (!p.locked) {
    const grip = ib("grip", tip(L("\u62D6\u52A8\u6392\u5E8F", "Drag to move"), L("\u70B9\u51FB\u67E5\u770B\u64CD\u4F5C", "Click for menu")), (e, t) => e.shiftKey ? S.extendBlocks(p, b) : blockMenu(p, b, t), "tiny grip", 18);
    const handle = div("block-handle", ib("plus", L("\u6DFB\u52A0\u5185\u5BB9\u5757", "Add a block"), (e, t) => slashMenu(p, b, t), "tiny", 17), grip);
    el.append(handle);
    dragBlock(p, b, el, grip);
  }
  el.append(body);
  const decoration = S.team?.ai.decoration(p, b);
  if (decoration) el.append(decoration);
  const count = S.team?.commentCount(p, b) || p.comments?.filter((c) => c.block === b.id && !c.resolved).length;
  if (count) el.append(btn("comment", String(count), () => comments(p, b), "btn small block-comment"));
  return el;
}
function renderBlocks(p) {
  const root = div("blocks");
  let closedDepth = -1, closedSlot = "", group = null, columns = null;
  const counters = [];
  p.blocks.forEach((b, i) => {
    const depth = b.depth || 0;
    const slot = (b.columns || "") + ":" + (b.columns ? b.side || 0 : 0);
    if (closedDepth !== -1 && slot === closedSlot && depth > closedDepth) return;
    closedDepth = b.type === "toggle" && toggleClosed(p, b) ? depth : -1;
    closedSlot = closedDepth !== -1 ? slot : "";
    counters.length = depth + 1;
    counters[depth] = b.type === "number" ? (counters[depth] || 0) + 1 : 0;
    const el = renderBlock(p, b, i, counters[depth]);
    if (!el) return;
    if (b.columns) {
      if (group !== b.columns) {
        group = b.columns;
        let maxSide = 1, ratioHint = b.columnRatio;
        for (let j = i; j < p.blocks.length && p.blocks[j].columns === group; j++) {
          maxSide = Math.max(maxSide, p.blocks[j].side || 0);
          if (!Number.isFinite(ratioHint)) ratioHint = p.blocks[j].columnRatio;
        }
        const count = Math.min(3, Math.max(2, maxSide + 1));
        columns = div("columns" + (count === 3 ? " columns-3" : ""), ...Array.from({ length: count }, () => div("column")));
        if (count === 2 && Number.isFinite(ratioHint)) {
          const ratio = Math.min(80, Math.max(20, ratioHint));
          columns.style.gridTemplateColumns = "minmax(0," + ratio + "fr) minmax(0," + (100 - ratio) + "fr)";
        }
        root.append(columns);
      }
      columns.children[clamp(b.side || 0, 0, columns.children.length - 1)].append(el);
    } else {
      group = null;
      columns = null;
      root.append(el);
    }
  });
  return root;
}
function jumpTo(p, id, reveal) {
  let target = element(p, id);
  if (!target && byId(p, id)) {
    for (const b of p.blocks) if (b.type === "toggle" && toggleClosed(p, b) && subtree(p, b).some((x) => x.id === id)) {
      if (reveal) reveal.add(b);
      else if (readingOnly(p)) readingToggles.set(b, false);
      else b.closed = false;
    }
    S.render();
    target = element(p, id);
  }
  if (!target) return;
  target.scrollIntoView({ behavior: moving() ? "smooth" : "instant", block: "center" });
  target.classList.add("flash");
  setTimeout(() => target.classList.remove("flash"), 1600);
}
function comments(p, b, quote) {
  if (S.team) return S.team.comments(p, b, quote);
  const text = h("textarea", { class: "input", placeholder: L("\u6DFB\u52A0\u8BC4\u8BBA\u2026", "Add a comment\u2026"), rows: 3 });
  const list = div("comments-list");
  let resolved = false;
  const draw = () => {
    const entries = (p.comments || []).filter((c) => (!b || b.id === c.block) && !!c.resolved === resolved);
    list.replaceChildren(...entries.map((c) => div(
      "comment",
      div(
        "row",
        span("workspace-logo", "B"),
        span("grow", workspaceName(S.doc)),
        span("meta", new Date(c.time).toLocaleString()),
        ib(c.resolved ? "undo" : "check", c.resolved ? L("\u91CD\u65B0\u6253\u5F00", "Reopen") : L("\u89E3\u51B3", "Resolve"), () => {
          change(title(p), () => c.resolved = !c.resolved, true, p);
          draw();
        }, "tiny"),
        ib("trash", L("\u5220\u9664", "Delete"), () => {
          change(title(p), () => p.comments = p.comments.filter((x) => x !== c), true, p);
          draw();
        }, "tiny")
      ),
      c.block ? btn(null, c.quote || plain(byId(p, c.block)?.html) || L("\u5173\u8054\u5185\u5BB9\u5757", "Linked block"), () => {
        closeModal();
        jumpTo(p, c.block);
      }, "btn small muted") : null,
      div("comment-body", c.text)
    )));
    if (!entries.length) list.append(note(L("\u8FD9\u91CC\u8FD8\u6CA1\u6709\u8BC4\u8BBA\u3002", "No comments here yet.")));
  };
  const submit = () => {
    if (!text.value.trim()) return;
    change(title(p), () => {
      p.comments ??= [];
      p.comments.push({ id: uid(), block: b?.id || null, quote, text: text.value.trim(), time: Date.now() });
    }, true, p);
    text.value = "";
    resolved = false;
    draw();
  };
  text.onkeydown = (e) => {
    if (!e.isComposing && (e.metaKey || e.ctrlKey) && e.key === "Enter") {
      stop(e);
      submit();
    }
  };
  draw();
  modal([
    modalHead(L("\u8BC4\u8BBA", "Comments")),
    div(
      "modal-body stack",
      toggle(L("\u663E\u793A\u5DF2\u89E3\u51B3\u7684\u8BC4\u8BBA", "Show resolved"), false, (v) => {
        resolved = v;
        draw();
      }),
      list,
      quote ? div("muted", quote) : null,
      text
    ),
    div("modal-foot", btn("comment", L("\u53D1\u9001", "Send"), submit, "btn primary"))
  ], { width: 500, focus: text });
}
const emojiList = [
  ["\u5E38\u7528", "Frequently used", "\u{1F4DA} \u{1F4DD} \u{1F4CC} \u{1F4D6} \u{1F4D2} \u{1F9ED} \u270D\uFE0F \u{1F4CE} \u{1F3AF} \u{1F4A1} \u2B50\uFE0F \u{1F516} \u2705 \u{1F525} \u{1F331} \u{1F5D3}\uFE0F \u2728 \u{1F5C2}\uFE0F \u{1F4C1} \u{1F5D2}\uFE0F \u{1F5C3}\uFE0F \u{1F3F7}\uFE0F \u{1F4CB} \u{1F4C5} \u{1F3E0}"],
  ["\u5DE5\u4F5C\u4E0E\u521B\u4F5C", "Work & creativity", "\u{1F4BC} \u{1F6E0}\uFE0F \u2699\uFE0F \u{1F9EA} \u{1F52C} \u{1F4D0} \u{1F9E9} \u{1F3A8} \u{1F4F7} \u{1F3AC} \u{1F39E}\uFE0F \u{1F3A5} \u{1F3A7} \u{1F3B9} \u{1F3BC} \u{1F3A4} \u{1F9F5} \u{1F310} \u{1F4BB} \u{1F5A5}\uFE0F \u{1F4F1} \u{1F4E1} \u{1F58A}\uFE0F \u{1F4E3} \u{1F517} \u{1F4CA} \u{1F4C8} \u{1F5FA}\uFE0F \u{1F680} \u{1F6F0}\uFE0F \u23F0 \u{1F570}\uFE0F \u{1F3C6} \u{1F4E6} \u{1F5C4}\uFE0F \u{1F5F3}\uFE0F"],
  ["\u751F\u6D3B", "Life", "\u2615\uFE0F \u{1FAD6} \u{1F375} \u{1F34A} \u{1F34E} \u{1F34B} \u{1F353} \u{1F950} \u{1F370} \u{1F951} \u{1F377} \u{1F382} \u26BD\uFE0F \u{1F3BE} \u{1F3C0} \u{1F3AE} \u{1F6B4} \u{1F9D8} \u{1F393} \u{1F9E2} \u{1F576}\uFE0F \u{1F6CB}\uFE0F \u{1F3E1} \u{1F48C} \u{1F408} \u{1F415} \u{1F40B} \u{1F43C} \u{1F425} \u{1F419} \u{1F98A} \u{1F98B} \u{1F41D} \u{1F984} \u{1F43E}"],
  ["\u81EA\u7136", "Nature", "\u{1F31E} \u{1F319} \u{1F30F} \u{1F308} \u{1F324}\uFE0F \u{1F327}\uFE0F \u2744\uFE0F \u26A1\uFE0F \u{1F30A} \u{1F33F} \u{1F340} \u{1F338} \u{1F337} \u{1F33B} \u{1F339} \u{1F335} \u{1F341} \u{1FAB7} \u{1F333} \u{1F334} \u{1F965} \u{1F344} \u26F0\uFE0F \u{1F5FB} \u{1F3D4}\uFE0F \u{1F30B} \u{1F3D6}\uFE0F \u{1F309} \u{1F30C} \u{1FA90} \u{1F4AB} \u2604\uFE0F"],
  ["\u8868\u60C5\u4E0E\u7B26\u53F7", "Smileys & symbols", "\u{1F600} \u{1F602} \u{1F970} \u{1F60E} \u{1F929} \u{1F973} \u{1F9D0} \u{1F914} \u{1F913} \u{1F634} \u{1F979} \u{1F60D} \u{1F44B} \u{1F44D} \u{1F44F} \u{1F64F} \u{1F4AA} \u2764\uFE0F \u{1F9E1} \u{1F49B} \u{1F49A} \u{1F499} \u{1F49C} \u{1F5A4} \u2B55\uFE0F \u2757\uFE0F \u2753 \u{1F6A9} \u{1F7E2} \u{1F7E1} \u{1F535} \u{1F7E3} \u{1F534} \u26AB\uFE0F \u{1F533} 1\uFE0F\u20E3 2\uFE0F\u20E3 3\uFE0F\u20E3"]
];
function emojiPicker(target, apply, removable = false) {
  const custom = input("", L("\u7C98\u8D34\u8868\u60C5\u6216\u8F93\u5165\u6587\u5B57", "Paste emoji or type text"), (v) => {
    const q = v.trim().toLowerCase();
    for (const [i, node] of [...grid.children].entries()) node.hidden = q && !emojiList[i].join(" ").toLowerCase().includes(q);
  }, { maxlength: 12, onkeydown: (e) => {
    if (e.key === "Enter" && custom.value.trim()) {
      stop(e);
      dismiss();
      apply(custom.value.trim());
    }
  } });
  const grid = div("emoji-grid", emojiList.map(([zh, en, s]) => div("", label(L(zh, en)), div("emoji-row", s.split(" ").map((ch) => btn(null, ch, () => {
    dismiss();
    apply(ch);
  }, "emoji-btn"))))));
  pop(
    target,
    [div("row pad", custom, removable ? btn(null, L("\u79FB\u9664", "Remove"), () => {
      dismiss();
      apply("");
    }, "btn subtle") : null), grid],
    { width: 346, focus: custom, arrows: false }
  );
}
const canStylePage = (p) => !p.locked && (!S.team || !S.team.public && S.team.canEdit(p));
function emoji(p, target) {
  if (!canStylePage(p)) return;
  emojiPicker(target, (value) => {
    if (S.doc.pages[p.id] === p && canStylePage(p)) change(title(p), () => p.icon = value, true, p);
  }, true);
}
const covers = [
  "#34554e",
  "#7b5360",
  "#354560",
  "#b89560",
  "#58545d",
  "#8d5541",
  "linear-gradient(130deg,#f5cf9b,#e58d70 53%,#af4e67)",
  "linear-gradient(150deg,#dce5de,#729b9d 52%,#254252)",
  "linear-gradient(100deg,#6b5a86,#b098aa 50%,#e3cdbf)",
  "linear-gradient(120deg,#203e3f,#3f7069,#a1ae89)",
  "linear-gradient(35deg,#19232a,#3e576d 60%,#b29a8c)",
  "linear-gradient(160deg,#eae3da,#bfb5a9 45%,#75695e)"
];
function coverMenu(p, target) {
  if (!canStylePage(p)) return;
  const r = pos(target);
  const save = (v) => {
    if (S.doc.pages[p.id] !== p || !canStylePage(p)) return;
    dismiss();
    change(title(p), () => {
      p.cover = v;
      p.position = 50;
    }, true, p);
  };
  pop(r, [
    div(
      "row pad",
      btn("upload", L("\u4E0A\u4F20\u56FE\u7247", "Upload image"), () => mediaPicker(r, "image", ([m]) => save(m)), "btn"),
      btn("link", L("\u94FE\u63A5", "Link"), () => mediaPicker(r, "image", ([m]) => save(m), { tab: "url" }), "btn"),
      grow(),
      p.cover ? btn(null, L("\u79FB\u9664", "Remove"), () => save(null), "btn subtle") : null
    ),
    line(),
    label(L("\u989C\u8272", "Color")),
    div("cover-grid", covers.map((bg, i) => h("button", { style: { background: bg }, "aria-label": L("\u5C01\u9762 ", "Cover ") + (i + 1), onclick: () => save({ preset: i }) })))
  ], { width: 378 });
}
function coverView(p, mini = false) {
  if (!p.cover) return null;
  const wrap = div(mini ? "mini-cover" : "cover");
  if (p.cover.preset != null) wrap.style.background = covers[p.cover.preset] || covers[0];
  else {
    const node = previewNode(p.cover, "image", { eager: !mini });
    node.style.objectPosition = "center " + (p.position ?? 50) + "%";
    wrap.append(node);
  }
  if (!mini && !p.locked) {
    const adjust = () => {
      const control = input(p.position ?? 50, "", (v) => {
        const img = $("img", wrap);
        if (img) img.style.objectPosition = "center " + v + "%";
      }, { type: "range", min: 0, max: 100 });
      pop(pos(wrap), [label(L("\u5782\u76F4\u4F4D\u7F6E", "Vertical position")), control, btn(null, L("\u4FDD\u5B58\u4F4D\u7F6E", "Save position"), () => {
        dismiss();
        change(title(p), () => p.position = Number(control.value), true, p);
      }, "btn primary wide-btn")], { align: "center" });
    };
    const replace = canStylePage(p) ? btn(null, L("\u66F4\u6362\u5C01\u9762", "Change cover"), (e, b) => coverMenu(p, b), "btn small") : null;
    if (replace || p.cover.preset == null) wrap.append(div("cover-actions", replace, p.cover.preset == null ? btn(null, L("\u8C03\u6574\u4F4D\u7F6E", "Reposition"), adjust, "btn small") : null));
  }
  return wrap;
}
function backlinks(p) {
  const indexed = S.team?.searchIndex?.incoming(p.id);
  if (indexed) return indexed;
  return pages(S.doc).filter((other) => {
    if (other.id === p.id) return false;
    if (other.blocks.some((b) => b.page === p.id || b.html?.includes("#/" + p.id) && [...b.html.matchAll(/#\/([\w-]+)/g)].some((hit) => hit[1] === p.id) || b.html?.includes('data-ref="' + p.id + '"'))) return true;
    return S.doc.dbs[other.db]?.columns.some((c) => c.type === "relation" && other.props[c.id]?.includes(p.id));
  });
}
const commentLabel = (p) => S.team && S.team.role(p) < 2 ? L("\u67E5\u770B\u8BC4\u8BBA", "View comments") : L("\u6DFB\u52A0\u8BC4\u8BBA", "Add comment");
function mobilePageActions(p, r) {
  const back = backlinks(p);
  return [
    back.length ? item("arrowUpRight", back.length + L(" \u4E2A\u53CD\u5411\u94FE\u63A5", " backlinks"), () => pop(r, [
      label(L("\u94FE\u63A5\u5230\u6B64\u9875\u9762", "Links to this page")),
      back.map((dest) => item(pageIcon(dest), title(dest), () => S.navigate(dest)))
    ], { sheet: true })) : null,
    canStylePage(p) && !p.cover ? item("image", L("\u6DFB\u52A0\u5C01\u9762", "Add cover"), () => coverMenu(p, r)) : null,
    !S.team ? item("comment", commentLabel(p), () => comments(p)) : null
  ];
}
function pageHeader(p, options = {}) {
  const root = div("page-header");
  if (p.icon) root.append(canStylePage(p) ? btn(null, p.icon, (e, t) => emoji(p, t), "page-emoji", L("\u66F4\u6362\u56FE\u6807", "Change icon")) : span("page-emoji", p.icon));
  const back = backlinks(p);
  const buttons = div(
    "doc-options",
    back.length ? btn("arrowUpRight", back.length + L(" \u4E2A\u53CD\u5411\u94FE\u63A5", " backlinks"), (e, b) => pop(b, [label(L("\u94FE\u63A5\u5230\u6B64\u9875\u9762", "Links to this page")), back.map((dest) => item(pageIcon(dest), title(dest), () => S.navigate(dest)))]), "btn small subtle") : null,
    canStylePage(p) && !p.icon ? btn("smile", L("\u6DFB\u52A0\u56FE\u6807", "Add icon"), (e, t) => emoji(p, t), "btn small subtle") : null,
    canStylePage(p) && !p.cover ? btn("image", L("\u6DFB\u52A0\u5C01\u9762", "Add cover"), (e, t) => coverMenu(p, t), "btn small subtle") : null,
    btn("comment", commentLabel(p), () => comments(p), "btn small subtle")
  );
  const placeholder = p.database ? L("\u65B0\u6570\u636E\u5E93", "New database") : L("\u672A\u547D\u540D", "New page");
  const titleEl = h("h1", {
    class: "page-title",
    role: "textbox",
    "aria-label": L("\u9875\u9762\u6807\u9898", "Page title"),
    dir: "auto",
    contenteditable: p.locked ? "false" : "plaintext-only",
    "data-placeholder": placeholder,
    oninput: () => {
      typing(p, p.id + "-title", () => {
        p.title = titleEl.textContent.replace(/[\r\n]/g, "");
        if (p.database && !S.team?.public && S.doc.dbs[p.blocks[0]?.db]) S.doc.dbs[p.blocks[0].db].title = p.title;
      }, "page", typingMarks(titleEl));
      $$('[data-page="' + p.id + '"] .page-open>.truncate').forEach((x) => {
        x.textContent = title(p);
        x.parentElement.setAttribute("aria-label", title(p));
      });
      if (p.id === S.pageId) {
        document.title = title(p) + " \xB7 " + workspaceName(S.doc);
        const last = $(".breadcrumb .crumb:last-child .truncate");
        if (last) {
          last.textContent = title(p);
          last.parentElement.setAttribute("aria-label", title(p));
        }
      }
    },
    onblur: () => {
      if (!titleEl.textContent) titleEl.replaceChildren();
    },
    onkeydown: (e) => {
      if (p.locked || e.isComposing || e.keyCode === 229 || !["Enter", "ArrowDown"].includes(e.key)) return;
      stop(e);
      const first = p.blocks[0];
      if (p.database) {
        S.addRow(p, first);
        return;
      }
      if (first && richTypes.includes(first.type)) {
        focusBlock(p, first, 0);
        return;
      }
      addText(p, 0);
    },
    onpaste: (e) => {
      stop(e);
      if (p.locked || !titleEl.isConnected || S.doc.pages[p.id] !== p) return;
      const clip = e.clipboardData;
      if (clip.files.length) {
        if (!p.database) insertMedia(p, 0, [...clip.files], { before: true });
        return;
      }
      const markdown = clip.getData("text/markdown");
      const text = clip.getData("text/plain") || markdown || "";
      if (p.database) {
        const lines = text.split(/[\r\n\u2028\u2029]+/);
        const name = lines.length > 1 ? lines.map((line2) => line2.trim()).filter(Boolean).join(" ") : text;
        if (name) document.execCommand("insertText", false, name);
        return;
      }
      const [first, ...tail] = (markdown || text).split(/\r\n?|\n/);
      document.execCommand("insertText", false, first);
      if (tail.length) {
        const more = parseMarkdown(tail.join("\n"), markdown || /^#{1,6}\s/.test(first) ? "markdown" : "paste");
        if (!more.length) return;
        change(title(p), () => p.blocks.unshift(...more), true, p);
        focusBlock(p, more.at(-1));
      }
    }
  }, p.title);
  root.append(buttons, titleEl);
  const db = p.database && S.doc.dbs[p.blocks[0]?.db];
  if (db?.description) {
    root.append(h("div", {
      class: "db-description",
      contenteditable: p.locked || db.locked ? "false" : "plaintext-only",
      oninput: (e) => typing(p, db.id + "-description", () => db.description = e.target.innerText)
    }, db.description));
  }
  const existing = p.comments?.filter((c) => !c.resolved && !c.block);
  if (existing?.length) root.append(btn("comment", existing.length + L(" \u6761\u8BC4\u8BBA", " comments"), () => comments(p), "btn small subtle"));
  return root;
}
function emptyPageOptions(p) {
  const choices = [
    ...S.team?.emptyChoices(p) || [],
    ...canEditStructure(p) ? [["table", L("\u6570\u636E\u5E93", "Database"), () => {
      if (S.doc.pages[p.id] !== p || p.locked || !canEditStructure(p)) return;
      change(title(p), () => {
        p.database = true;
        p.full = true;
        p.blocks = [createDB(S.doc, p, p.title, [col("title", L("\u540D\u79F0", "Name")), col("multi", L("\u6807\u7B7E", "Tags"))], [newView("table", L("\u8868\u683C", "Table"))])];
      }, true, p);
    }]] : [],
    ["image", L("\u56FE\u7247", "Image"), () => insertKind(p, p.blocks[0], "image")],
    ["video", L("\u89C6\u9891", "Video"), () => insertKind(p, p.blocks[0], "video")],
    ...!S.team?.public ? [
      ["upload", L("\u5BFC\u5165", "Import"), () => S.importFiles(p)],
      ["book", L("\u6A21\u677F\u4E2D\u5FC3", "Templates"), () => templateGallery(p)]
    ] : []
  ];
  return div("starter", label(L("\u5F00\u59CB\u4F7F\u7528", "Get started with")), div("cluster", choices.map(([ic, text, fn]) => btn(ic, text, fn, "btn starter-btn"))));
}
function documentView(p, peek = false) {
  const root = h("article", { class: "doc" + (p.columnLayout ? " column-layout" : "") + (p.full || p.database ? " full" : "") + (p.small ? " compact" : "") + (p.icon ? " with-icon" : "") + (p.cover ? " with-cover" : "") + (p.database ? " full-db" : "") + (p.locked ? " locked" : "") + (peek ? " peek-doc" : "") + " font-" + (p.font || "default"), "data-doc": p.id });
  const header = pageHeader(p, { peek });
  if (p.notionLayout) root.classList.add("notion-layout");
  const content = div("page-content", header);
  if (p.template) content.prepend(div("template-banner", icon("page"), L("\u6B63\u5728\u7F16\u8F91\u6570\u636E\u5E93\u6A21\u677F", "Editing a database template")));
  const db = S.doc.dbs[p.db];
  if (db) {
    root.classList.add("record-doc");
    content.append(S.rowProperties(p, db));
    if (p.notionLayout) content.append(div(
      "record-discussion",
      span("", L("\u8BA8\u8BBA", "Discussion")),
      btn("comment", commentLabel(p), () => comments(p), "btn subtle")
    ));
  }
  const body = renderBlocks(p);
  content.append(body);
  if (!p.db && !p.database && !p.locked && p.blocks.length === 1 && p.blocks[0].type === "text" && !plain(p.blocks[0].html)) {
    const choices = emptyPageOptions(p);
    body.addEventListener("input", () => {
      choices.hidden = !!$(".rich", body)?.textContent;
    });
    content.append(choices);
  }
  const end = h("div", { class: "page-end", onclick: () => {
    if (p.database || p.locked) return;
    const b = p.blocks.at(-1);
    if (b?.type === "text" && !plain(b.html) && !b.columns && element(p, b)) focusBlock(p, b);
    else addText(p, p.blocks.length);
  } });
  append(root, coverView(p), content, end);
  if (p.database) {
    root.ondragover = root.ondrop = (e) => {
      if (!e.dataTransfer?.types?.includes("Files") && !e.dataTransfer?.files?.length) return;
      stop(e);
      e.dataTransfer.dropEffect = "none";
    };
  } else if (!p.locked) {
    root.ondragover = (e) => {
      if (e.dataTransfer.types.includes("Files")) {
        stop(e);
        e.dataTransfer.dropEffect = "copy";
      }
    };
    root.ondrop = (e) => {
      if (e.dataTransfer?.files.length) {
        stop(e);
        insertMedia(p, p.blocks.length - 1, [...e.dataTransfer.files]);
      }
    };
  }
  return root;
}
function setupEditor() {
  setupRich();
  setupSelection();
  Object.assign(S, { convert, convertBlocks, turnBlocksType, moveBlocks, blockMenu, insertKind, putBlock, removeBlock, duplicateBlock, emoji, emojiPicker, comments, focusBlock, coverView, jumpTo, configureView, mobilePageActions, templates: templateGallery });
  document.addEventListener("paste", (e) => {
    if (e.defaultPrevented || e.target.closest("input,textarea,[contenteditable],#dialog,#pop,.db-cell,.bl-pane,.bl-inline-writer")) return;
    const p = editing();
    if (!p || p.database || p.locked || S.cell) return;
    if (e.clipboardData?.files?.length) {
      stop(e);
      insertMedia(p, p.blocks.length - 1, [...e.clipboardData.files]);
      return;
    }
    const copied = readBlockClipboard(e.clipboardData, p);
    if (!copied) return;
    stop(e);
    const picked = S.blockSelection?.();
    const anchor = picked?.page === p.id && picked.ids?.length ? byId(p, picked.ids.at(-1)) : null;
    S.releaseBlocks?.();
    change(title(p), () => {
      if (anchor && p.blocks.includes(anchor)) {
        const idx = p.blocks.indexOf(anchor), after = blockSubtreeEnd(p.blocks, idx), depth = anchor.depth || 0;
        if (depth || anchor.columns) {
          for (const x of copied) {
            delete x.columns;
            delete x.side;
            delete x.columnRatio;
            delete x.columnCount;
            x.depth = clamp(depth + (x.depth || 0), 0, 8);
            if (anchor.columns) {
              x.columns = anchor.columns;
              x.side = anchor.side;
            }
          }
        }
        p.blocks.splice(after, 0, ...copied);
      } else if (p.blocks.length === 1 && p.blocks[0].type === "text" && !plain(p.blocks[0].html) && !p.blocks[0].columns) {
        p.blocks.splice(0, 1, ...copied);
      } else {
        p.blocks.push(...copied);
      }
      normalizeColumnGroups(p.blocks);
    }, true, p);
    const last = copied.at(-1);
    if (last) focusBlock(p, last);
  });
}
export {bindCommandSearch, canInsertAt, chartTypeForQuery, columnPlacement, configureView, coverView, documentView, focusBlock, jumpTo, pageHeader, placeBlocks, renderBlocks, setupEditor, singleHeading, slashChoices}
