// Auto-generated from web/editor.ts by ops/web-build.ts. Do not edit directly.
import {S, activeWorkspaceName, change, changeSinglePage, typing, title, editing, locationFor, canEditStructure, canDescribeDatabase, hasPageAccess, viewOwner, sessionOwner, editablePageTarget} from './state.js'
import {windowTitle, block, canMergeBlocks, normalizeColumnGroups, shiftBlockSubtree, splicePastedBlocks, pages, trashed, blockSubtreeEnd, canIndentTrees, indentTrees, newView, createDB, col, uid, clamp, safeURL, same, parseDelimited, importedCaption} from './model.js'
import {$, $$, h, div, span, grow, append, btn, ib, icon, input, toggle, label, item, line, note, checkbox, pageIcon, pop, hasPop, dismiss, pos, modal, modalHead, closeModal, toast, tip, L, stop, dragResize, isComposingInput} from './ui.js'
import {cleanHTML, typedHTML, fillRich, plain, isBlankStarterPage, privateRefs, textHTML, saveRange, restoreRange, insertRich, wrapRange, toggleInlineCode, isFormatInput, dispatchFormatInput, splitAt, caret, editorText, offsetOf, pointOffset, textPoint, inlineMarkdown, parseMarkdown, linkPrompt, setupRich, typingMarks, editorMark} from './rich.js'
import {simpleTable} from './simple.js'
import {pageWidget, widgetSettings} from './page-widgets.js'
import {pageFont} from './page-fonts.js'
import {setupSelection, removeBlocks, canEditBlockTree, canArrangeBlocks, canReorderBlocks, readBlockClipboard, copiedHTML, mountedBlocks, rowLookup, listNumber, paragraphNodes, LOCAL_PATCH_MAX} from './blocks.js'
import {blockColorClass, changeBlockAttributes, sameBlockAttributes, replayBlockAttributes, paintPageAppearance} from './blocks.js'
import {mediaBlock, editBlockLabel, mediaPicker, previewNode, lightbox, insertMedia, mediaKind, linkMedia, embedURL} from './media.js'
import {clearSlot, inheritSlot, slotOf, sameLane, partition, resizePair, tracks, setWeights} from './page-layout.js'
import {moving, animateUI, positions, reorder} from './motion.js'
import {codeBlock, indentCodeText} from './code-block.js'
import {templateGallery} from './templates.js'
import {bindCommandSearch, createEditorCommands} from './editor-commands.js'
import {chartTerms, chartTypeForQuery, columnPlacement, configureView, createEditorStructure, databaseCommand, placeBlocks, structureCommand} from './editor-structure.js'
const isStarterChoice = (v) => Array.isArray(v) && v.length >= 3 && typeof v[0] === "string" && typeof v[1] === "string" && typeof v[2] === "function";
const isTableBlock = (b) => Array.isArray(b.cells) && b.cells.length > 0 && Array.isArray(b.widths);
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
  columns4: ["panel", "\u56DB\u680F", "4 columns", "\u56DB\u5217\u5E76\u6392\u6392\u7248", "columns4 4col \u56DB\u680F \u5206\u680F"],
  columns5: ["panel", "\u4E94\u680F", "5 columns", "\u4E94\u5217\u5E76\u6392\u6392\u7248", "columns5 5col \u4E94\u680F \u5206\u680F"],
  columns6: ["panel", "\u516D\u680F", "6 columns", "\u516D\u5217\u5E76\u6392\u6392\u7248", "columns6 6col \u516D\u680F \u5206\u680F"],
  clock: ["clock", "\u65F6\u949F", "Clock", "\u672C\u5730\u6A21\u62DF\u65F6\u949F", "\u65F6\u95F4 \u6302\u949F clock widget"],
  month: ["calendar", "\u8FF7\u4F60\u6708\u5386", "Mini calendar", "\u5C0F\u578B\u6708\u5386\u4E0E\u4ECA\u65E5\u6807\u8BB0", "\u65E5\u5386 \u6708\u4EFD month widget"],
  embed: ["external", "\u5D4C\u5165\u7F51\u9875", "Embed web page", "\u70B9\u51FB\u52A0\u8F7D\u5916\u90E8\u7F51\u9875\u5C0F\u7EC4\u4EF6", "\u7F51\u9875 \u5D4C\u5165 embed widget"],
  date: ["calendar", "\u4ECA\u5929\u7684\u65E5\u671F", "Today", "\u63D2\u5165\u4ECA\u5929\u7684\u65E5\u671F", "today \u4ECA\u5929"]
};
const richTypes = ["text", "h1", "h2", "h3", "todo", "bullet", "number", "toggle", "quote", "callout", "code"];
const lists = ["bullet", "number", "todo"];
const mediaTypes = ["image", "video", "audio", "file"];
const placeholders = { h1: ["\u4E00\u7EA7\u6807\u9898", "Heading 1"], h2: ["\u4E8C\u7EA7\u6807\u9898", "Heading 2"], h3: ["\u4E09\u7EA7\u6807\u9898", "Heading 3"], todo: ["\u5F85\u529E", "To-do"], bullet: ["\u5217\u8868", "List"], number: ["\u5217\u8868", "List"], toggle: ["\u6298\u53E0\u5217\u8868", "Toggle"], quote: ["\u5F15\u7528", "Quote"], callout: ["\u5199\u70B9\u4EC0\u4E48\u2026", "Callout"], code: ["\u8F93\u5165\u4EE3\u7801\u2026", "Type code\u2026"] };
const byId = (p, id) => id ? p.blocks.find((b) => b.id === id) : void 0;
const element = (p, b) => b ? $('[data-doc="' + p.id + '"] .block[data-bid="' + (typeof b === "string" ? b : b.id) + '"]') : null;
function subtree(p, b) {
  const i = p.blocks.indexOf(b);
  if (i < 0) return [];
  return p.blocks.slice(i, blockSubtreeEnd(p.blocks, i));
}
function focusBlock(p, b, at = "end") {
  queueMicrotask(() => {
    const target = element(p, b);
    if (!target) return;
    const field = $(".rich,.simple-edit,.db-title", target);
    if (!field) {
      const pending = $(".bl-db-loading", target);
      if (pending) {
        pending.tabIndex = -1;
        pending.focus({ preventScroll: true });
      }
      target.scrollIntoView({ block: "nearest" });
      return;
    }
    if (field.closest(".code-source[hidden]")) {
      $('.code-views [aria-pressed="true"]', target)?.focus({ preventScroll: true });
      target.scrollIntoView({ block: "nearest" });
      return;
    }
    caret(field, at);
    if (!field.textContent) field.scrollIntoView({ block: "nearest" });
  });
}
function addText(p, idx, depth = 0) {
  const next = block("text", "", { depth });
  editParagraphs(p, idx, 0, [next], () => p.blocks.splice(idx, 0, next));
  focusBlock(p, next);
}
function removeBlock(p, b) {
  removeBlocks(p, [b], true);
}
const blockEditable = (p, b) => S.doc?.pages[p.id] === p && p.blocks.includes(b) && !p.locked && !p.database && (!S.team || S.team.canEdit(p));
const editorStructure = createEditorStructure({
  blockTypes,
  richTypes,
  mediaTypes,
  byId,
  element,
  subtree,
  blockEditable,
  focusBlock,
  removeBlock,
  duplicateLeaf: (p, b, copy) => {
    const items = [b];
    editParagraphs(p, p.blocks.indexOf(b), 1, items, () => {
      const added = copy();
      if (added) items.push(added);
    }, void 0, b.type === "page" || b.type === "database" ? "workspace" : "page");
  },
  openSlashMenu: (p, b, anchor) => editorCommands.slashMenu(p, b, anchor),
  openComments: (p, b, quote) => comments(p, b, quote)
});
const { duplicateBlock, moveBlocks, turnIntoPage, asType, turnBlocksType, convert, convertBlocks, blockMenu, putBlock, insertKind, dragBlock } = editorStructure;
function canInsertAt(p, b, source) {
  return editorStructure.canInsertAt(p, b, source);
}
const editorCommands = createEditorCommands({
  blockTypes,
  mediaTypes,
  extraPrefixes: { chart: Object.values(chartTerms).flat() },
  isDatabaseCommand: databaseCommand,
  isStructureCommand: structureCommand,
  canEditStructure,
  blockEditable,
  columnPlacement,
  resolveChartType: chartTypeForQuery,
  insertKind,
  getSlashExtras: (p, b, fromTyping) => (S.team?.slash(p, b, fromTyping) ?? []).filter((c) => c.id !== "equation" || richTypes.includes(b.type) && b.type !== "code"),
  getMentionPages: (p, q) => S.doc ? pages(S.doc).filter((t) => t.id !== p.id && title(t).toLowerCase().includes(q)) : [],
  getMentionItems: (p, q, select) => S.team?.mentionItems(p, q, select) || [],
  title,
  locationFor,
  pageIcon,
  plain,
  offsetOf,
  saveRange,
  restoreRange,
  wrapRange,
  isComposingInput: (target) => isComposingInput(target ?? void 0),
  stop,
  L,
  h,
  div,
  span,
  grow,
  icon,
  input,
  label,
  btn,
  item,
  pop,
  hasPop,
  dismiss,
  pos,
  querySelector: (selector, root) => $(selector, root),
  querySelectorAll: (selector, root = document) => Array.from(root.querySelectorAll(selector))
});
const slashChoices = editorCommands.slashChoices;
const textShortcuts = {
  "#": { type: "h1" },
  "##": { type: "h2" },
  "###": { type: "h3" },
  "-": { type: "bullet" },
  "*": { type: "bullet" },
  "+": { type: "bullet" },
  "1.": { type: "number" },
  "1)": { type: "number" },
  ">": { type: "toggle" },
  '"': { type: "quote" },
  "|": { type: "quote" },
  "!": { type: "callout", emoji: "\u{1F4A1}" },
  "\uFF01": { type: "callout", emoji: "\u{1F4A1}" }
};
function blockShortcutPrefix(blockType, prefix) {
  if (typeof prefix !== "string" || !prefix || prefix.length > 5 || /[\r\n]/.test(prefix)) return null;
  const normalized = prefix.replaceAll("\xA0", " ");
  if (blockType === "text" && Object.hasOwn(textShortcuts, normalized)) return textShortcuts[normalized];
  const task = /^([-*+] )?\[([ xX]?)\]$/.exec(normalized);
  if (!task || blockType !== "text" && (blockType !== "bullet" || task[1])) return null;
  return { type: "todo", checked: /[xX]/.test(task[2]) };
}
function singleLineShortcut(blockType, text) {
  if (typeof text !== "string" || !text || /[\r\n]/.test(text)) return null;
  const normalized = text.replaceAll("\xA0", " ");
  const m = /^(#{1,3}|[-*+]\s+\[[ xX]?\]|\[[ xX]?\]|1[.)]|[-*+>"|!！])[ \t]+(\S.*)$/.exec(normalized);
  if (!m) return null;
  const prefix = m[1].replace(/\s+/g, " ");
  const matched = blockShortcutPrefix(blockType, prefix);
  return matched ? { ...matched, body: text.slice(-m[2].length) } : null;
}
function singleHeading(text) {
  const match = typeof text === "string" && /^(#{1,3})[ \t]+(\S[^\n\r]*)$/.exec(text);
  return match ? { type: "h" + match[1].length, title: match[2] } : null;
}
function applyBlockShortcut(p, b, el, shortcut, nextHtml, caretAt, beforeMark) {
  if (p.locked || !blockEditable(p, b)) return false;
  if (privateRefs(b.html) !== privateRefs(nextHtml)) return false;
  const index = p.blocks.indexOf(b);
  if (index < 0) return false;
  const before = beforeMark ?? editorMark(el);
  const targetOffset = caretAt === "end" ? plain(nextHtml).length : Number(caretAt) || 0;
  const marks = before && before.bid === b.id ? {
    before,
    after: { ...before, previous: void 0, next: void 0, anchor: targetOffset, focus: targetOffset, anchorRight: false, focusRight: false },
    session: 0
  } : void 0;
  const mutate = () => {
    b.type = shortcut.type;
    b.html = nextHtml;
    if (shortcut.type === "todo") b.checked = !!shortcut.checked;
    else delete b.checked;
    if (shortcut.type === "callout") b.emoji = b.emoji || shortcut.emoji || "\u{1F4A1}";
  };
  if (shortcut.type === "toggle") change(title(p), mutate, true, p, "", "page", marks);
  else editParagraphs(p, index, 1, [b], mutate, marks, p.db || p.notionLayout ? "workspace" : "page");
  focusBlock(p, b, caretAt);
  return true;
}
function warnReference() {
  toast(L("\u53D7\u4FDD\u62A4\u7684\u5F15\u7528\u9700\u8981\u4FDD\u7559\u5728\u539F\u533A\u5757\uFF0C\u8BF7\u5728\u5F15\u7528\u524D\u540E\u7F16\u8F91\u3002", "Keep protected references in the original block. Edit the text around them."));
}
function editInput(e, p, b, el) {
  if (el.dataset.slashHint) delete el.dataset.slashHint;
  if (isComposingInput(el) && (e.isComposing || /composition/i.test(e.inputType || ""))) return;
  const settled = e.type === "compositionend" || e.type === "ink:composition-recovered";
  const marks = typingMarks(el);
  const typed = settled || e.inputType === "insertText" || e.inputType === "deleteContentBackward" || e.inputType === "deleteContentForward";
  let html = typed ? typedHTML(el) : cleanHTML(el.innerHTML);
  const existing = privateRefs(b.html), incoming = privateRefs(html);
  if (!existing && incoming) {
    if (e.isComposing) return;
    for (const foreign of el.querySelectorAll("span[data-bl-private]")) foreign.remove();
    html = cleanHTML(el.innerHTML);
    toast(L("\u5DF2\u8DF3\u8FC7\u5176\u4ED6\u533A\u5757\u7684\u53D7\u4FDD\u62A4\u5F15\u7528", "Skipped protected references from another block."));
  } else if (existing !== incoming) {
    if (e.isComposing) return;
    const at2 = marks?.before.anchor ?? offsetOf(el);
    fillRich(el, b.html);
    if (document.activeElement === el) caret(el, at2);
    warnReference();
    return;
  }
  if (!settled && !e.isComposing && e.inputType === "insertText" && (b.type === "text" || b.type === "bullet") && (e.data == null || /[ \u00a0]$/.test(e.data) || !b.html && e.data.length > 1) && !isComposingInput(el)) {
    const sel = getSelection();
    if (sel?.isCollapsed && sel.anchorNode && el.contains(sel.anchorNode)) {
      const at2 = offsetOf(el);
      if (!b.html && !el.children.length && at2 === el.textContent?.length) {
        const whole = singleLineShortcut(b.type, el.textContent);
        if (whole && applyBlockShortcut(p, b, el, whole, inlineMarkdown(whole.body), "end", marks?.before)) return;
      }
      if (at2 >= 2 && at2 <= 6) {
        const before = editorText(el).slice(0, at2);
        const shortcut = /[ \u00a0]$/.test(before) && blockShortcutPrefix(b.type, before.slice(0, -1));
        if (shortcut && applyBlockShortcut(p, b, el, shortcut, splitAt(el)[1], 0, marks?.before)) return;
      }
    }
  }
  if (settled && html === (b.html || "")) return;
  const serial = S.editSerial;
  const group = isFormatInput(e) ? "" : b.id;
  const prior = p.notionLayout && b.type === "text" && !b.mediaCaption ? p.blocks[p.blocks.indexOf(b) - 1] : void 0;
  if (prior && importedCaption(prior, b) === "paragraph") {
    typing(p, group, () => {
      prior.caption = "";
      b.mediaCaption = true;
      b.html = html;
    }, "page", marks);
  } else typing(p, group, { block: b, html }, "page", marks);
  if (p.db && serial !== S.editSerial && !e.isComposing) S.recordBodyChanged?.(p);
  if (!e.bubbles && /^h[123]$/.test(b.type)) el.dispatchEvent(new CustomEvent("ink:outline-sync", { bubbles: true }));
  if (e.isComposing || b.type === "code" || settled && el !== document.activeElement) return;
  if (S.team?.onText(p, b, el)) return;
  const text = editorText(el), at = offsetOf(el);
  if (!editorCommands.isLiteralSlash(e, p, b, text) && at === text.length && /^[/／][^/／\n]{0,25}$/.test(text)) {
    editorCommands.slashMenu(p, b, el, text.slice(1), true);
    return;
  }
  const match = text.slice(0, at).match(/[@＠]([^@＠\s]{0,36})$/);
  if (match) {
    editorCommands.mention(p, b, el, match);
    return;
  }
  editorCommands.dismissIfFor(el);
  if (!settled && at === text.length && b.type === "text" && ["---", "```"].includes(text)) {
    e?.preventDefault?.();
    insertKind(p, b, text === "---" ? "divider" : "code", { replace: true });
    return;
  }
  if (!settled && e.inputType === "insertText" && getSelection()?.isCollapsed && getSelection()?.anchorNode?.nodeType === 3) {
    const head = text.slice(0, at);
    if (/[*~`]$/.test(head)) {
      const token = head.match(/(\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|`([^`\n]+)`|(?<!\*)\*([^*\s](?:[^*\n]*[^*\s])?)\*)$/);
      if (token) {
        const r = saveRange();
        if (r && r.startOffset >= token[0].length) {
          const tag = token[2] ? "strong" : token[3] ? "s" : token[4] ? "code" : "em";
          r.setStart(r.startContainer, r.startOffset - token[0].length);
          wrapRange(el, r, tag, {}, token[2] || token[3] || token[4] || token[5] || "");
        }
      }
    }
  }
}
function indentCodeBlock(el, text, outdent) {
  const s = getSelection();
  if (!el.isConnected || !el.isContentEditable || isComposingInput(el) || !s?.anchorNode || !s.focusNode || !el.contains(s.anchorNode) || !el.contains(s.focusNode)) return;
  if (el.querySelector('a,[contenteditable="false"],[data-bl-private],[data-person],[data-bl-equation]')) {
    warnReference();
    return;
  }
  const anchor = pointOffset(el, s.anchorNode, s.anchorOffset);
  const focus = s.isCollapsed ? anchor : pointOffset(el, s.focusNode, s.focusOffset);
  const res = indentCodeText(text, anchor, focus, outdent);
  if (!res) return;
  const inputType = outdent ? "formatOutdent" : "formatIndent";
  if (!el.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType })) || !el.isConnected || !el.isContentEditable) return;
  el.innerHTML = textHTML(res.text);
  const [sn, sp] = textPoint(el, res.anchor, res.anchor > res.focus);
  const [en, ep] = textPoint(el, res.focus, res.focus > res.anchor);
  s.setBaseAndExtent(sn, sp, en, ep);
  dispatchFormatInput(el, inputType);
}
function indentBlocks(p, b, direction) {
  if (!canEditBlockTree(p, [b])) return;
  const run = subtree(p, b);
  if (!canIndentTrees(p.blocks, run, direction)) return;
  const apply = () => indentTrees(p.blocks, run, direction);
  editParagraphs(p, p.blocks.indexOf(b), run.length, run, apply);
  focusBlock(p, b);
}
function neighbor(p, b, direction) {
  const lookup = rowLookup(p);
  let i = p.blocks.indexOf(b) + direction;
  while (i >= 0 && i < p.blocks.length) {
    const next = p.blocks[i];
    if (richTypes.includes(next.type) && lookup(next)) return next;
    i += direction;
  }
}
function joinProtected(p, left, right) {
  if (!privateRefs(right.html)) return false;
  const index = p.blocks.indexOf(left);
  if (left.type !== "text" || right.type !== "text" || left.depth || right.depth || left.columns || right.columns || privateRefs(left.html) || p.comments?.some((comment) => comment.block === left.id) || Object.keys(left).some((key) => !["id", "type", "html", "depth"].includes(key)) || index < 0 || p.blocks[index + 1] !== right) {
    warnReference();
    return true;
  }
  const at = plain(left.html).length;
  change(title(p), () => {
    right.html = (left.html || "") + (right.html || "");
    p.blocks.splice(index, 1);
  }, true, p, "", "page");
  focusBlock(p, right, at);
  return true;
}
function editParagraphs(p, index, count, items, apply, marks, fallback = "page") {
  const paint = paragraphNodes(p, index, count, items);
  if (!paint) return change(title(p), apply, true, p, "", fallback, marks);
  let applied = false;
  const update = () => {
    apply();
    applied = true;
  };
  if (p.db || p.notionLayout) changeSinglePage(p, update, marks);
  else change(title(p), update, false, p, "", "page", marks);
  if (applied && S.doc?.pages[p.id] === p) {
    S.releaseBlocks?.();
    if (!paint()) S.render();
  }
}
function repaintTableOrMedia(p, index, next, base) {
  if (p.database || p.id !== (S.peekId || S.pageId) || S.expanded && !S.peekId) return false;
  const scope = S.peekId ? "#peek .peek-overlay:not(.leaving)" : "#scroll";
  const body = $(scope + ' [data-doc="' + CSS.escape(p.id) + '"] .blocks');
  const view = body && mountedBlocks.get(body);
  if (!body || view?.page !== p) return false;
  const prior = p.blocks[index];
  const row = body.querySelector('.block[data-bid="' + CSS.escape(prior.id) + '"]');
  if (!row) return false;
  if (prior.type === "table") {
    const table = row.querySelector(":scope > .simple-table");
    if (!table || row.parentElement !== body || prior.columns || next.columns || !isTableBlock(next) || prior.depth !== next.depth || !sameBlockAttributes(prior, next)) return false;
    const left = table.scrollLeft;
    p.blocks[index] = next;
    const replacement = view.row(index);
    const fresh = replacement?.querySelector(":scope > .simple-table");
    if (!replacement || !fresh) {
      p.blocks[index] = prior;
      return false;
    }
    row.replaceWith(replacement);
    if (left) fresh.scrollLeft = left;
    return true;
  }
  if (base?.blocks.includes(prior) || !same({ ...prior, align: void 0, width: void 0 }, { ...next, align: void 0, width: void 0 })) return false;
  const wrap = row.querySelector(":scope > .media-wrap");
  const fig = wrap?.querySelector(":scope > .media-figure");
  if (!wrap || !fig) return false;
  for (const field of ["align", "width"]) {
    if (Object.hasOwn(next, field)) Object.assign(prior, { [field]: next[field] });
    else delete prior[field];
  }
  wrap.className = "media-wrap align-" + (prior.align || "center");
  fig.style.width = clamp(Number(prior.width) || 100, 12, 100) + "%";
  return true;
}
function repaintParagraphHistory(prior) {
  const doc = S.doc, next = doc?.pages[prior.id], base = S.base?.pages[prior.id];
  if (!doc || !next || next === prior || base === prior || base?.blocks === prior.blocks || readingOnly(next) || next.trash) return false;
  const withoutAppearance = (p) => ({ ...p, updated: 0, blocks: [], small: void 0, full: void 0, font: void 0 });
  if (!same(withoutAppearance(prior), withoutAppearance(next))) return false;
  const styleChanged = prior.small !== next.small || prior.full !== next.full || prior.font !== next.font;
  if (styleChanged) {
    if (!same(prior.blocks, next.blocks) || !paintPageAppearance(next)) return false;
    for (const key of ["small", "full", "font"]) {
      if (Object.hasOwn(next, key)) Object.assign(prior, { [key]: next[key] });
      else delete prior[key];
    }
    prior.updated = next.updated;
    doc.pages[prior.id] = prior;
    if (prior.db) S.recordBodyChanged?.(prior, true);
    return true;
  }
  const old = prior.blocks, fresh = next.blocks, limit = Math.min(old.length, fresh.length);
  let index = 0, tail = 0;
  const matches = (a, b) => a.id === b.id && a.html === b.html && a.type === b.type && a.depth === b.depth && a.emoji === b.emoji && sameBlockAttributes(a, b) && (a.type !== "table" || same(a, b)) && a.align === b.align && a.width === b.width;
  while (index < limit && matches(old[index], fresh[index])) index++;
  while (tail < limit - index && matches(old[old.length - 1 - tail], fresh[fresh.length - 1 - tail])) tail++;
  const remove = old.length - index - tail, add = fresh.length - index - tail;
  if (!remove && !add) return replayToggleHistory(prior, next, base);
  const attributes = remove === add && old[index].id === fresh[index].id && old[index].type === fresh[index].type && old[index].html === fresh[index].html && old[index].depth === fresh[index].depth && old[index].emoji === fresh[index].emoji && old[index].align === fresh[index].align && old[index].width === fresh[index].width && !sameBlockAttributes(old[index], fresh[index]);
  if (!attributes && Math.max(remove, add) > LOCAL_PATCH_MAX) return false;
  const changed = fresh.slice(index, index + add);
  if (!same(old.slice(0, index), fresh.slice(0, index)) || !same(old.slice(index + remove), fresh.slice(index + add))) return false;
  if (remove === 1 && add === 1 && old[index].id === fresh[index].id && old[index].type === fresh[index].type && (old[index].type === "table" || mediaTypes.includes(old[index].type)) && repaintTableOrMedia(prior, index, fresh[index], base)) {
    prior.updated = next.updated;
    doc.pages[prior.id] = prior;
    S.releaseBlocks?.();
    if (prior.db) S.recordBodyChanged?.(prior, true);
    return true;
  }
  if (attributes) {
    if (!replayBlockAttributes(prior, index, changed, base)) return false;
    prior.updated = next.updated;
    doc.pages[prior.id] = prior;
    S.releaseBlocks?.();
    if (prior.db) S.recordBodyChanged?.(prior, true);
    return true;
  }
  const paint = paragraphNodes(prior, index, remove, changed);
  if (!paint) return false;
  old.splice(index, remove, ...changed);
  prior.updated = next.updated;
  doc.pages[prior.id] = prior;
  S.releaseBlocks?.();
  return paint();
}
function paragraphMarks(el, source, target, offset) {
  const before = editorMark(el);
  if (!before || before.bid !== source.id) return;
  return {
    before,
    after: {
      ...before,
      bid: target.id,
      previous: void 0,
      next: void 0,
      anchor: offset,
      focus: offset,
      anchorRight: false,
      focusRight: false
    },
    session: 0
  };
}
function exitListOrQuote(p, b, index, at = "end") {
  if (!["quote", ...lists, "h1", "h2", "h3"].includes(b.type) || !blockEditable(p, b)) return asType(p, b, "text");
  editParagraphs(p, index, 1, [b], () => {
    b.type = "text";
    delete b.checked;
    delete b.closed;
  });
  focusBlock(p, b, at);
}
const emptySelection = /* @__PURE__ */ new WeakSet();
function blockKey(e, p, b, el) {
  if (S.team?.onKey(e, p, b, el)) return;
  if (e.isComposing || e.keyCode === 229 || p.locked || editorCommands.commandKeys(e, el)) return;
  const key = e.key, mod = e.metaKey || e.ctrlKey, selection = getSelection();
  const index = p.blocks.indexOf(b), offset = offsetOf(el), text = editorText(el);
  const collapsed = Boolean(selection?.isCollapsed);
  if (mod && !e.altKey && key.toLowerCase() === "a" && !text) {
    stop(e);
    if (emptySelection.delete(el)) S.selectBlocks?.(p, p.blocks[0], p.blocks.at(-1));
    else emptySelection.add(el);
    return;
  }
  if (key !== "Control" && key !== "Meta") emptySelection.delete(el);
  if (mod && !e.altKey) {
    const lower = key.toLowerCase();
    if (lower === "a" && !collapsed && selection?.rangeCount && selection.getRangeAt(0).toString() === el.textContent && el.textContent) {
      stop(e);
      S.selectBlocks?.(p, p.blocks[0], p.blocks.at(-1));
      return;
    }
    if (lower === "d") {
      stop(e);
      duplicateBlock(p, b);
      return;
    }
    if (b.type === "code") {
      if (["b", "i", "u", "e", "k"].includes(lower) || lower === "s" && e.shiftKey) {
        stop(e);
        return;
      }
    } else {
      if (lower === "k" && !collapsed) {
        stop(e);
        linkPrompt(el, saveRange());
        return;
      }
      if (lower === "e" && !collapsed) {
        stop(e);
        toggleInlineCode(el, saveRange());
        return;
      }
      if (lower === "s" && e.shiftKey) {
        stop(e);
        document.execCommand("strikeThrough");
        return;
      }
    }
    if (key === "Enter" && ["todo", "toggle"].includes(b.type)) {
      if (!el.isConnected || isComposingInput(el)) return;
      stop(e);
      if (b.type === "todo") {
        changeBlockAttributes(p, [b], { checked: !b.checked });
        return;
      }
      if (!markClosed(p, b)) focusBlock(p, b, offset);
      return;
    }
    if (e.shiftKey && ["ArrowUp", "ArrowDown"].includes(key)) {
      stop(e);
      const ordered = p.blocks.slice();
      if (!shiftBlockSubtree(ordered, index, key === "ArrowUp" ? -1 : 1) || !canReorderBlocks(p, ordered)) return;
      let lo = 0, hi = ordered.length;
      while (lo < hi && p.blocks[lo] === ordered[lo]) lo++;
      while (hi > lo && p.blocks[hi - 1] === ordered[hi - 1]) hi--;
      if (lo < hi) editParagraphs(p, lo, hi - lo, ordered.slice(lo, hi), () => {
        p.blocks = ordered;
      }, void 0, "page");
      focusBlock(p, b, offset);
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
  if (key === " " && !mod && !e.altKey && collapsed && offset > 0 && offset <= 5 && (b.type === "text" || b.type === "bullet") && !isComposingInput(el)) {
    const shortcut = blockShortcutPrefix(b.type, text.slice(0, offset));
    if (shortcut) {
      const [, after] = splitAt(el);
      if (applyBlockShortcut(p, b, el, shortcut, after, 0)) {
        stop(e);
        return;
      }
    }
  }
  if (key === "Tab") {
    stop(e);
    if (b.type === "code") {
      if (blockEditable(p, b)) indentCodeBlock(el, text, e.shiftKey);
    } else indentBlocks(p, b, e.shiftKey ? -1 : 1);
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
      else exitListOrQuote(p, b, index);
      return;
    }
    const [before, after] = splitAt(el);
    const refs = privateRefs(b.html);
    if (refs && refs !== privateRefs(before)) {
      if (b.type !== "text" || b.columns || privateRefs(before) || privateRefs(after) !== refs) {
        warnReference();
        return;
      }
      const left = block("text", "", { html: before, depth: b.depth || 0 });
      change(title(p), () => {
        b.html = after;
        p.blocks.splice(index, 0, left);
      }, true, p, "", "page");
      focusBlock(p, b, 0);
      return;
    }
    const nested = b.type === "toggle" && !b.closed && (b.depth || 0) < 8;
    const next = block(lists.includes(b.type) ? b.type : "text", "", { html: after, depth: (b.depth || 0) + Number(nested) });
    if (b.columns) inheritSlot(next, b);
    const at = b.type === "toggle" && b.closed ? index + subtree(p, b).length : index + 1;
    const marks = paragraphMarks(el, b, next, 0);
    if (b.type === "toggle" && b.closed && !after && !refs && before === b.html) {
      editParagraphs(p, at, 0, [next], () => p.blocks.splice(at, 0, next), marks);
      focusBlock(p, next, 0);
      return;
    }
    editParagraphs(p, index, 1, [b, next], () => {
      b.html = before;
      if (!before && after && /^h[123]$/.test(b.type)) {
        next.type = b.type;
        b.type = "text";
      }
      p.blocks.splice(at, 0, next);
    }, marks);
    focusBlock(p, next, 0);
    return;
  }
  if (key === "Backspace" && collapsed && offset === 0 && !mod && !e.altKey) {
    stop(e);
    if (b.type !== "text") {
      exitListOrQuote(p, b, index, 0);
      return;
    }
    if (b.depth) {
      indentBlocks(p, b, -1);
      return;
    }
    const prev = p.blocks[index - 1];
    if (prev && canMergeBlocks(prev, b, richTypes) && element(p, prev)) {
      if (joinProtected(p, prev, b)) return;
      const old = plain(prev.html).length;
      editParagraphs(p, index - 1, 2, [prev], () => {
        prev.html = (prev.html || "") + (b.html || "");
        p.blocks.splice(index, 1);
        normalizeColumnGroups(p.blocks);
      }, paragraphMarks(el, b, prev, old));
      focusBlock(p, prev, old);
    } else if (prev && !text && blockSubtreeEnd(p.blocks, index) === index + 1 && (!b.columns || p.blocks.some((x) => x !== b && sameLane(x, b)))) {
      removeBlock(p, b);
    } else if (!prev) caret($('[data-doc="' + p.id + '"] .page-title'));
    return;
  }
  if (key === "Delete" && collapsed && offset === text.length && !mod) {
    const next = p.blocks[index + 1];
    if (next && canMergeBlocks(b, next, richTypes) && element(p, next)) {
      stop(e);
      if (next.type === "toggle" && next.closed && !canEditBlockTree(p, [next])) {
        toast(L("\u6298\u53E0\u5185\u5BB9\u5305\u542B\u53D7\u4FDD\u62A4\u7684\u533A\u5757\uFF0C\u65E0\u6CD5\u5408\u5E76\u3002", "This toggle contains protected blocks and cannot be merged."));
        return;
      }
      if (joinProtected(p, b, next)) return;
      editParagraphs(p, index, 2, [b], () => {
        if (next.type === "toggle" && next.closed) {
          for (const child of subtree(p, next).slice(1)) child.depth = Math.max(0, (child.depth || 0) - 1);
        }
        b.html = (b.html || "") + (next.html || "");
        p.blocks.splice(index + 1, 1);
        normalizeColumnGroups(p.blocks);
      });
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
    S.selectBlocks?.(p, b);
  }
}
function pasteBlock(e, p, b, el) {
  if (p.locked) return;
  stop(e);
  const clip = e.clipboardData;
  if (!clip) return;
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
    if (privateRefs(b.html) !== privateRefs(retained)) {
      toast(L("\u8BF7\u5728\u53D7\u4FDD\u62A4\u7684\u5F15\u7528\u540E\u7C98\u8D34", "Paste after the protected reference"));
      return;
    }
    const leafEmpty = !toggle2 && b.type === "text" && !before2 && !after2 && subtree(p, b).length === 1;
    const keepGrid = leafEmpty && !b.columns && base === 0;
    for (const x of copied) {
      if (!keepGrid) {
        clearSlot(x);
      }
      x.depth = clamp(base + (x.depth || 0), 0, 8);
      if (b.columns) inheritSlot(x, b);
    }
    const prepend = !toggle2 && !before2 && !!after2;
    const tail = after2 && !prepend ? block("text", "", { html: after2, depth: base, ...slotOf(b) }) : null;
    const startIdx2 = p.blocks.indexOf(b);
    const canLocal = !toggle2 && startIdx2 >= 0 && !b.columns && !copied.some((x) => x.columns) && subtree(p, b).length === 1;
    const nextItems = leafEmpty ? copied : prepend ? [...copied, b] : [b, ...copied, ...tail ? [tail] : []];
    const applyCopied = () => {
      const idx = p.blocks.indexOf(b);
      if (idx < 0) return;
      if (leafEmpty) {
        p.blocks.splice(idx, 1, ...copied);
      } else if (toggle2) {
        b.html = before2;
        const at2 = b.closed ? idx + subtree(p, b).length : idx + 1;
        p.blocks.splice(at2, 0, ...copied, ...tail ? [tail] : []);
      } else if (prepend) {
        b.html = after2;
        p.blocks.splice(idx, 0, ...copied);
      } else {
        b.html = before2;
        const at2 = idx + subtree(p, b).length;
        p.blocks.splice(at2, 0, ...copied, ...tail ? [tail] : []);
      }
      normalizeColumnGroups(p.blocks);
    };
    if (canLocal) editParagraphs(p, startIdx2, 1, nextItems, applyCopied, void 0, "page");
    else change(title(p), applyCopied, true, p, "", "page");
    const last2 = prepend ? b : tail || copied.at(-1);
    if (last2) focusBlock(p, last2, richTypes.includes(last2.type) && !tail && !prepend ? "end" : 0);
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
        if (b.type !== "toggle" && pastedTable) {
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
      editParagraphs(p, p.blocks.indexOf(b), 1, [b], () => {
        b.type = heading.type;
        b.html = inlineMarkdown(heading.title);
      });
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
  if (privateRefs(b.html) !== privateRefs(blocks.find((x) => x.id === b.id)?.html)) {
    warnReference();
    return;
  }
  const startIdx = p.blocks.indexOf(b);
  const splitClosed = b.type === "toggle" && b.closed && blocks.length > 1;
  const applyPaste = () => {
    const idx = p.blocks.indexOf(b);
    if (idx < 0) return;
    if (b.type === "toggle" && b.closed && blocks.length > 1) {
      const runLen = subtree(p, b).length;
      p.blocks = p.blocks.slice(0, idx).concat(blocks[0], p.blocks.slice(idx + 1, idx + runLen), blocks.slice(1), p.blocks.slice(idx + runLen));
    } else {
      p.blocks = p.blocks.slice(0, idx).concat(blocks, p.blocks.slice(idx + 1));
    }
  };
  if (!splitClosed && startIdx >= 0) editParagraphs(p, startIdx, 1, blocks, applyPaste, void 0, "page");
  else change(title(p), applyPaste, true, p, "", "page");
  const last = blocks.at(-1);
  if (!last) return;
  const at = after ? Math.max(0, plain(last.html).length - plain(after).length) : "end";
  focusBlock(p, last, richTypes.includes(last.type) ? at : 0);
}
function editable(p, b, first = false) {
  function settle(e) {
    el.removeEventListener("ink:composition-recovered", settle);
    if (el.isConnected && S.doc?.pages[p.id] === p && !p.locked) editInput(e, p, b, el);
  }
  const hint = placeholders[b.type];
  const placeholder = hint ? L(hint[0], hint[1]) : L("\u8F93\u5165\u300C/\u300D\u4F7F\u7528\u547D\u4EE4", "Type \u2018/\u2019 for commands");
  const el = fillRich(h("div", {
    class: "rich" + (first ? " first" : "") + (b.checked && b.type === "todo" ? " done" : ""),
    contenteditable: !p.locked,
    role: "textbox",
    "aria-readonly": p.locked ? "true" : null,
    "aria-multiline": "true",
    "aria-label": placeholder,
    "data-placeholder": p.locked ? "" : placeholder,
    spellcheck: b.type !== "code",
    dir: "auto",
    oncompositionstart: () => {
      delete el.dataset.slashHint;
      el.addEventListener("ink:composition-recovered", settle, { once: true });
    },
    oninput: (e) => editInput(e, p, b, el),
    oncompositionend: settle,
    onpointerdown: () => {
      emptySelection.delete(el);
    },
    onkeydown: (e) => blockKey(e, p, b, el),
    onpaste: (e) => pasteBlock(e, p, b, el),
    onblur: () => {
      emptySelection.delete(el);
      if (!el.textContent && el.innerHTML === "<br>") el.replaceChildren();
    }
  }), b.html);
  return el;
}
const readingToggles = /* @__PURE__ */ new WeakMap();
const readingOnly = (p) => Boolean(p.locked || S.team && !S.team.canEdit(p));
let jumpReveals = /* @__PURE__ */ new WeakSet();
function resetJumpReveals() {
  jumpReveals = /* @__PURE__ */ new WeakSet();
}
function toggleClosed(p, b) {
  if (jumpReveals.has(b)) return false;
  if (S.team?.commentReveals?.has(b)) return false;
  if (readingOnly(p)) return readingToggles.get(b) ?? !!b.closed;
  readingToggles.delete(b);
  return !!b.closed;
}
function paintToggle(p, b) {
  if (S.doc?.pages[p.id] !== p || p.id !== (S.peekId || S.pageId) || S.expanded && !S.peekId || S.team && S.team.role(p) < 1 || p.database) return false;
  const body = $(
    (S.peekId ? "#peek" : "#scroll") + ' [data-doc="' + CSS.escape(p.id) + '"] .blocks'
  );
  if (!body?.foldedBlocks || mountedBlocks.get(body)?.page !== p) return false;
  const row = $('.b-toggle[data-bid="' + CSS.escape(b.id) + '"]', body);
  const marker = row?.querySelector(":scope > .rich-wrap > .toggle-marker");
  const index = p.blocks.indexOf(b);
  if (!row || !marker || row.closest(".blocks") !== body || index < 0 || row.parentElement !== body && !row.parentElement?.classList.contains("column")) return false;
  const closed = toggleClosed(p, b);
  if (marker.getAttribute("aria-expanded") === String(!closed)) return true;
  const children = p.blocks.slice(index + 1, blockSubtreeEnd(p.blocks, index));
  const before = p.blocks.length <= 650 ? positions(body, ".block[data-bid]", "bid") : null;
  const folded = body.foldedBlocks;
  if (closed) {
    let current = row.nextElementSibling;
    const visible = [];
    const releases = [];
    for (const child of children) {
      if (folded.has(child.id)) continue;
      if (!current || current.getAttribute("data-bid") !== child.id) return false;
      if (child.type === "database") {
        const ctx = S.context?.(child.id);
        if (!ctx?.releaseDetached || ctx.p !== p || ctx.b !== child || ctx.root.parentElement !== current || !child.db || S.doc.dbs[child.db] !== ctx.db || ctx.access !== S.team?.access || ctx.v.layout === "form" || ctx.root.contains(document.activeElement)) return false;
        releases.push(ctx.releaseDetached);
      }
      visible.push(current);
      current = current.nextElementSibling;
    }
    const losingFocus = visible.some((el) => el.contains(document.activeElement));
    for (const el of visible) el.remove();
    for (const release of releases) if (!release()) return false;
    for (const child of children) folded.add(child.id);
    if (losingFocus) marker.focus({ preventScroll: true });
  } else {
    if (!children.every((child) => folded.has(child.id) && (child.type !== "database" || child.db && S.doc?.dbs[child.db] && !S.context?.(child.id)))) return false;
    const { elements, foldedBlocks } = visibleBlockRows(p, children, index + 1);
    const fragment = document.createDocumentFragment();
    for (const el of elements.values()) fragment.append(el);
    row.after(fragment);
    for (const child of children) if (!foldedBlocks.has(child.id)) folded.delete(child.id);
  }
  marker.replaceChildren(icon(closed ? "right" : "down", 15));
  marker.setAttribute("aria-expanded", String(!closed));
  S.releaseBlocks?.();
  body.dispatchEvent(new CustomEvent("ink:outline-sync", { bubbles: true }));
  if (before) reorder(before, body, ".block[data-bid]", "bid", 212);
  return true;
}
function replayToggleHistory(p, next, base) {
  const index = p.blocks.findIndex((b2, i) => b2.type === "toggle" && b2.closed !== next.blocks[i].closed);
  const b = p.blocks[index], doc = S.doc;
  if (!b || !doc || base?.blocks.includes(b)) return false;
  const source = next.blocks[index];
  const update = (target) => {
    if (Object.hasOwn(source, "closed")) target.closed = source.closed;
    else delete target.closed;
  };
  const expected = p.blocks.slice();
  expected[index] = { ...b };
  update(expected[index]);
  if (!same(expected, next.blocks)) return false;
  update(b);
  jumpReveals.delete(b);
  S.team?.commentReveals?.delete(b);
  p.updated = next.updated;
  doc.pages[p.id] = p;
  const local = paintToggle(p, b);
  if (local && p.db) S.recordBodyChanged?.(p, true);
  return local;
}
function markClosed(p, b, trigger) {
  if (trigger && !trigger.isConnected || isComposingInput() || S.doc?.pages[p.id] !== p || p.id !== (S.peekId || S.pageId) || !p.blocks.includes(b) || S.team && S.team.role(p) < 1) return true;
  const host = trigger?.closest("#peek,#scroll") || document;
  const refocus = trigger === document.activeElement;
  const opened = toggleClosed(p, b);
  if (!opened) {
    const start = p.blocks.indexOf(b), end = blockSubtreeEnd(p.blocks, start);
    for (let i = start + 1; i < end; i++) jumpReveals.delete(p.blocks[i]);
  }
  if (jumpReveals.has(b) || S.team?.commentReveals?.has(b)) {
    jumpReveals.delete(b);
    S.team?.commentReveals?.delete(b);
  } else if (readingOnly(p)) {
    readingToggles.set(b, !opened);
  } else {
    let applied = false;
    changeSinglePage(p, () => {
      b.closed = !opened;
      applied = true;
    });
    if (!applied || S.doc?.pages[p.id] !== p) return true;
    if (p.db) S.recordBodyChanged?.(p, true);
  }
  const local = paintToggle(p, b);
  if (!local) S.render();
  S.team?.repaintQuotes?.();
  const marker = $('[data-doc="' + CSS.escape(p.id) + '"] .block[data-bid="' + CSS.escape(b.id) + '"] .toggle-marker', host);
  if (refocus && document.activeElement === document.body && S.doc?.pages[p.id] === p && (!S.team || S.team.role(p) >= 1))
    marker?.focus({ preventScroll: true });
  const svg = marker?.querySelector("svg");
  if (svg) animateUI(svg, [{ rotate: opened ? "-90deg" : "90deg" }, { rotate: "0deg" }], 170);
  return local;
}
function renderRich(p, b, i, num) {
  const el = editable(p, b, !i && p.blocks.length === 1);
  if (b.type === "todo") {
    const box = checkbox(b.checked, (checked) => {
      if (!box.isConnected || !changeBlockAttributes(p, [b], { checked })) box.checked = !!b.checked;
    }, L("\u5B8C\u6210\u5F85\u529E", "Complete to-do"));
    box.onmousedown = (e) => {
      if (e.button === 0 && document.activeElement === el && !isComposingInput(el)) e.preventDefault();
    };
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
  if (b.type === "callout") return div("callout-wrap", btn(null, b.emoji === "\u2726" && (b.aiSpec || b.agentId) ? icon("sparkles", 18) : b.emoji || icon("bulb", 18), (_e, t) => {
    if (!blockEditable(p, b)) return;
    const ownsView = viewOwner(), before = b.emoji;
    emojiPicker(t, (x) => {
      const doc = S.doc, page = doc?.pages[p.id], target = page && byId(page, b.id);
      if (!ownsView() || !doc || !page || !target || trashed(doc, page) || target.type !== "callout" || target.emoji !== before || !blockEditable(page, target) || !element(page, target)) return toast(L("\u6807\u6CE8\u6216\u6743\u9650\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u3002", "The callout or its permissions changed. Select it again."));
      if (x === target.emoji) return;
      editParagraphs(page, page.blocks.indexOf(target), 1, [target], () => {
        target.emoji = x;
      });
    });
  }, "callout-icon"), el);
  if (b.type === "code") return codeBlock(p, b, el);
  return el;
}
function blockContents(p, b, i, num) {
  if (richTypes.includes(b.type)) return renderRich(p, b, i, num);
  if (b.type === "divider") return div("divider-block", h("hr"));
  if (b.type === "table") return isTableBlock(b) ? simpleTable(p, b, !!readingOnly(p), editorCommands) : null;
  if (b.type === "database") {
    const node = S.database?.(p, b);
    return node instanceof Node ? node : null;
  }
  if (mediaTypes.includes(b.type)) return mediaBlock(p, b, p.locked);
  if (["page", "link"].includes(b.type)) {
    const doc = S.doc;
    const dest = doc && b.page ? doc.pages[b.page] : void 0;
    if (!doc || !dest || trashed(doc, dest)) return b.type === "page" ? null : span("muted", L("\u9875\u9762\u5DF2\u79FB\u9664", "Page removed"));
    const link = btn(pageIcon(dest, 20), [span("page-link-name", title(dest)), b.type === "link" ? icon("arrowUpRight", 14) : null], () => S.navigate(dest), "page-link");
    link.oncontextmenu = (e) => {
      stop(e);
      S.pageMenu?.(dest, e, true);
    };
    return link;
  }
  if (b.type === "widget") return pageWidget(p.id, b, p.locked ? void 0 : () => {
    const current = editablePageTarget(p);
    const settings = (item2) => [item2.kind, item2.tone, item2.url, item2.caption, item2.height];
    const original = settings(b);
    widgetSettings(b, (next) => {
      const live = current(), target = live && byId(live, b.id);
      if (!live || !target || target.type !== "widget" || !same(original, settings(target))) {
        toast(L("\u5C0F\u7EC4\u4EF6\u6216\u6743\u9650\u5DF2\u53D8\u5316\uFF0C\u672A\u4FDD\u5B58\u3002\u8F93\u5165\u5185\u5BB9\u4ECD\u5728\u6B64\u5904\u3002", "The widget or access changed. Your draft is still here."));
        return false;
      }
      if (same(original, settings(next))) return true;
      let applied = false;
      change(title(live), () => {
        delete target.url;
        delete target.caption;
        delete target.height;
        Object.assign(target, next);
        applied = true;
      }, true, live, "", "page");
      return applied;
    });
  });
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
      editBlockLabel(p, b, "name", L("\u4E66\u7B7E\u540D\u79F0", "Bookmark name"));
    };
    return link;
  }
  if (b.type === "toc") return div("toc", span("muted", L("\u9875\u9762\u6807\u9898\u4F1A\u81EA\u52A8\u663E\u793A\u5728\u8FD9\u91CC", "Headings will appear here")));
  return fillRich(div("rich"), b.html);
}
function renderBlock(p, b, i, num) {
  const body = blockContents(p, b, i, num);
  if (!body) return null;
  const el = h("div", {
    class: "block b-" + b.type + blockColorClass(b),
    "data-bid": b.id,
    style: { "--indent": (b.depth || 0) * 25 + "px" }
  });
  el.style.setProperty("--indent", (b.depth || 0) * 25 + "px");
  if (b.mediaCaption || p.notionLayout && importedCaption(p.blocks[i - 1], b) === "paragraph") el.classList.add("media-caption");
  if (!p.locked) {
    const grip = ib("grip", tip(L("\u62D6\u52A8\u6392\u5E8F", "Drag to move"), L("\u70B9\u51FB\u67E5\u770B\u64CD\u4F5C", "Click for menu")), (e, t) => e.shiftKey ? S.extendBlocks?.(p, b) : blockMenu(p, b, t), "tiny grip", 18);
    const handle = div("block-handle", ib("plus", L("\u6DFB\u52A0\u5185\u5BB9\u5757", "Add a block"), (_e, t) => editorCommands.slashMenu(p, b, t), "tiny", 17), grip);
    if (b.type === "table") handle.classList.add("table-handle");
    el.append(handle);
    dragBlock(p, b, el, grip);
  }
  if (b.upload) el.classList.add("uploading");
  if (p.showcase && b.type === "text") el.classList.add("showcase-text");
  el.append(body);
  const decoration = S.team?.ai.decoration(p, b);
  if (decoration instanceof Node) el.append(decoration);
  const count = S.team?.commentCount(p, b) || p.comments?.filter((c) => c.block === b.id && !c.resolved).length;
  if (count) el.append(btn("comment", String(count), () => comments(p, b), "btn small block-comment"));
  return el;
}
function laneDivider(p, grid, g, index) {
  const handle = document.createElement("div");
  handle.className = "lane-divider";
  handle.tabIndex = 0;
  handle.role = "separator";
  handle.setAttribute("aria-orientation", "vertical");
  handle.setAttribute("aria-label", L("\u8C03\u6574\u7B2C " + (index + 1) + " \u680F\u5BBD\u5EA6", "Resize column " + (index + 1)));
  handle.title = L("\u62D6\u52A8\u6216\u6309\u65B9\u5411\u952E\u8C03\u6574\uFF0C\u53CC\u51FB\u5747\u5206", "Drag or use arrows to resize. Double-click to equalize.");
  const show = (weights) => {
    grid.style.gridTemplateColumns = tracks(weights);
    const percent = Math.round(weights[index] / weights.reduce((a, b) => a + b, 0) * 100);
    handle.setAttribute("aria-valuenow", String(percent));
    handle.dataset.value = percent + "%";
  };
  show(g.weights);
  const commit = (weights) => {
    if (!grid.isConnected || !blockEditable(p, g.items[0]) || !canEditStructure(p) || !canArrangeBlocks(p, g.items)) return;
    const at = p.blocks.indexOf(g.items[0]);
    if (g.items.some((b, i) => p.blocks[at + i] !== b)) return;
    const sumA = g.weights.reduce((a, b) => a + b, 0), sumB = weights.reduce((a, b) => a + b, 0);
    if (sumA > 0 && sumB > 0 && g.weights.length === weights.length && g.weights.every((w, i) => Math.abs(w / sumA - weights[i] / sumB) < 1e-6)) return;
    change(title(p), () => {
      for (const b of g.items) setWeights(b, g.depth, weights);
    }, true, p, "", "page");
  };
  handle.ondblclick = (e) => {
    stop(e);
    commit(g.weights.map(() => 1));
  };
  handle.onkeydown = (e) => {
    if (!["ArrowLeft", "ArrowRight", "Home"].includes(e.key)) return;
    stop(e);
    const id = g.items[0].id;
    commit(e.key === "Home" ? g.weights.map(() => 1) : resizePair(g.weights, index, (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 0.05 : 0.01)));
    const gridNow = element(p, id)?.closest(".columns");
    let target = gridNow;
    while (target && Number(target.getAttribute("data-level")) > g.depth) target = target.parentElement?.closest(".columns") ?? null;
    target?.querySelectorAll(":scope > .column > .lane-divider")[index]?.focus({ preventScroll: true });
  };
  handle.onpointerdown = (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    const width = Array.from(grid.children).reduce((sum, n) => sum + n.getBoundingClientRect().width, 0);
    if (!width) return;
    const current = editablePageTarget(p);
    const pointer = e.pointerId;
    if (e.isTrusted) handle.setPointerCapture(pointer);
    handle.classList.add("dragging");
    let next = g.weights;
    const reset = () => {
      if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
      handle.classList.remove("dragging");
      show(g.weights);
    };
    dragResize(e, (dx) => {
      next = Math.abs(dx) < 1 ? g.weights : resizePair(g.weights, index, dx / width);
      show(next);
    }, () => {
      reset();
      if (next !== g.weights && current() === p) commit(next);
    }, reset);
  };
  return handle;
}
function renderBlocks(p) {
  const root = renderBlockRange(p, p.blocks, 0);
  mountedBlocks.set(root, {
    page: p,
    row: (i) => renderBlock(p, p.blocks[i], i, listNumber(p.blocks, i)),
    columns: (start, end) => {
      const group = renderBlockRange(p, p.blocks.slice(start, end), start);
      return group.childElementCount === 1 ? group.querySelector(":scope > .columns") : null;
    }
  });
  return root;
}
function visibleBlockRows(p, items, first) {
  const foldedBlocks = /* @__PURE__ */ new Set();
  let closed;
  const counters = [];
  const elements = /* @__PURE__ */ new Map();
  items.forEach((b, offset) => {
    const i = first + offset;
    const depth = b.depth || 0;
    if (closed && sameLane(b, closed) && depth > (closed.depth || 0)) {
      foldedBlocks.add(b.id);
      return;
    }
    closed = b.type === "toggle" && toggleClosed(p, b) ? b : void 0;
    if (i && !sameLane(b, p.blocks[i - 1])) counters.length = 0;
    counters.length = depth + 1;
    counters[depth] = b.type === "number" ? (counters[depth] || 0) + 1 : 0;
    const el = renderBlock(p, b, i, counters[depth]);
    if (el) elements.set(b, el);
  });
  return { foldedBlocks, elements };
}
function renderBlockRange(p, items, first) {
  const { foldedBlocks, elements } = visibleBlockRows(p, items, first);
  const root = Object.assign(div("blocks"), { foldedBlocks });
  if (p.blocks.length >= 120 && !p.db && !p.database && !p.notionLayout) root.classList.add("long-prose");
  function draw(items2, parent, depth) {
    partition(items2, depth, (b) => {
      const el = elements.get(b);
      if (el) parent.append(el);
    }, (group) => {
      const grid = div("columns columns-" + group.lanes.length);
      grid.dataset.level = String(depth);
      grid.style.gridTemplateColumns = tracks(group.weights);
      const resizable = !p.locked && canEditStructure(p) && canArrangeBlocks(p, group.items);
      group.lanes.forEach((lane, i) => {
        const column = div("column");
        draw(lane, column, depth + 1);
        grid.append(column);
        if (i < group.lanes.length - 1 && resizable)
          column.append(laneDivider(p, grid, group, i));
      });
      parent.append(grid);
    });
  }
  draw(items, root, 0);
  return root;
}
let cancelHighlight;
function highlightJump(target, smooth) {
  cancelHighlight?.();
  let observer, timer = 0;
  const clear = () => {
    clearTimeout(timer);
    observer?.disconnect();
    target.classList.remove("flash");
    if (cancelHighlight === clear) cancelHighlight = void 0;
  };
  cancelHighlight = clear;
  const paint = () => {
    if (cancelHighlight !== clear) return;
    observer?.disconnect();
    clearTimeout(timer);
    target.classList.add("flash");
    timer = window.setTimeout(clear, 1650);
  };
  if (!smooth || typeof IntersectionObserver === "undefined") return paint();
  observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) paint();
  });
  observer.observe(target);
  timer = window.setTimeout(clear, 4e3);
}
function jumpTo(p, id, reveal, align = "center") {
  let target = element(p, id);
  if (!target) {
    const index = p.blocks.findIndex((b) => b.id === id);
    if (index < 0) return;
    const overrides = reveal || jumpReveals;
    let outer;
    for (let i = 0; i < index; i++) {
      const b = p.blocks[i];
      if (b.type !== "toggle" || !toggleClosed(p, b) || blockSubtreeEnd(p.blocks, i) <= index) continue;
      outer ??= b;
      overrides.add(b);
    }
    if (!outer || !paintToggle(p, outer)) S.render();
    if (!reveal) S.team?.repaintQuotes?.();
    target = element(p, id);
  }
  if (!target) return;
  const smooth = moving();
  target.scrollIntoView({ behavior: smooth ? "smooth" : "instant", block: align });
  if (align === "start") target.dispatchEvent(new CustomEvent("ink:outline-jump", { bubbles: true, detail: id }));
  highlightJump(target, smooth);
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
        span("workspace-logo", "\u661F"),
        span("grow", activeWorkspaceName()),
        span("meta", new Date(c.time).toLocaleString()),
        ib(c.resolved ? "undo" : "check", c.resolved ? L("\u91CD\u65B0\u6253\u5F00", "Reopen") : L("\u89E3\u51B3", "Resolve"), () => {
          change(title(p), () => c.resolved = !c.resolved, true, p, "", "page");
          draw();
        }, "tiny"),
        ib("trash", L("\u5220\u9664", "Delete"), () => {
          change(title(p), () => p.comments = (p.comments || []).filter((x) => x !== c), true, p, "", "page");
          draw();
        }, "tiny")
      ),
      c.block ? btn(null, c.quote || plain(byId(p, c.block)?.html) || L("\u5173\u8054\u5185\u5BB9\u5757", "Linked block"), () => {
        closeModal();
        if (c.block) jumpTo(p, c.block);
      }, "btn small muted") : null,
      div("comment-body", c.text)
    )));
    if (!entries.length) list.append(note(L("\u8FD9\u91CC\u8FD8\u6CA1\u6709\u8BC4\u8BBA\u3002", "No comments here yet.")));
  };
  const submit = () => {
    const body = (text.value || "").trim();
    if (!body) return;
    change(title(p), () => {
      p.comments ??= [];
      p.comments.push({ id: uid(), block: b?.id || null, quote, text: body, time: Date.now() });
    }, true, p, "", "page");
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
    for (const [i, node] of [...grid.children].entries()) if (node instanceof HTMLElement) node.hidden = Boolean(q && !emojiList[i].join(" ").toLowerCase().includes(q));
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
function styleTarget(p, field) {
  const ownsView = viewOwner();
  const value = (page) => field === "icon" ? page.icon : [page.cover, page.coverMode, page.position];
  const initial = structuredClone(value(p));
  return (notify = true) => {
    const live = S.doc?.pages[p.id];
    if (!ownsView()) return;
    if (live && !trashed(S.doc, live) && canStylePage(live) && same(value(live), initial)) return live;
    if (notify) toast(L("\u9875\u9762\u6837\u5F0F\u6216\u6743\u9650\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u3002", "The page style or access changed. Choose again."));
  };
}
function emoji(p, target) {
  if (!canStylePage(p)) return;
  const current = styleTarget(p, "icon");
  emojiPicker(target, (value) => {
    const live = current();
    if (live && live.icon !== value) change(title(live), () => live.icon = value, true, live, "", "page");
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
  const pickerTarget = typeof DOMRectReadOnly === "function" && r instanceof DOMRectReadOnly ? r : {
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
    width: r.width,
    height: r.height,
    x: r.left,
    y: r.top,
    toJSON: () => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, x: r.left, y: r.top })
  };
  const current = styleTarget(p, "cover");
  const save = (v) => {
    const live = current();
    if (!live) return;
    dismiss();
    change(title(live), () => {
      live.cover = v;
      live.position = 50;
      if (!v || v.preset != null) delete live.coverMode;
    }, true, live, "", "page");
  };
  pop(r, [
    div(
      "row pad",
      btn("upload", L("\u4E0A\u4F20\u56FE\u7247", "Upload image"), () => mediaPicker(pickerTarget, "image", ([m]) => {
        if (m) save(m);
      }), "btn"),
      btn("link", L("\u94FE\u63A5", "Link"), () => mediaPicker(pickerTarget, "image", ([m]) => {
        if (m) save(m);
      }, { tab: "url" }), "btn"),
      grow(),
      p.cover ? btn(null, L("\u79FB\u9664", "Remove"), () => save(null), "btn subtle") : null
    ),
    line(),
    label(L("\u989C\u8272", "Color")),
    div("cover-grid", covers.map((bg, i) => h("button", { style: { background: bg }, "aria-label": L("\u5C01\u9762 ", "Cover ") + (i + 1), onclick: () => save({ preset: i }) })))
  ], { width: 378 });
}
function coverTone(wrap, img) {
  if (!wrap.classList.contains("cover-fit") || !img.naturalWidth || wrap.style.getPropertyValue("--cover-tone")) return;
  if (!img.src.startsWith("blob:") && !img.src.startsWith(location.origin + "/")) return;
  const sample = document.createElement("canvas");
  sample.width = sample.height = 1;
  const ctx = sample.getContext("2d");
  if (!ctx) return;
  try {
    ctx.drawImage(img, 0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    if (a > 32) wrap.style.setProperty("--cover-tone", "rgb(" + r + " " + g + " " + b + ")");
  } catch {
  }
}
function adjustCover(p, wrap, button) {
  let mode = p.coverMode;
  const current = styleTarget(p, "cover");
  const container = wrap.closest("#scroll,#peek");
  const show = (fit, position) => {
    const banner = wrap.isConnected ? wrap : current(false) && container?.querySelector('[data-doc="' + p.id + '"] > .cover');
    if (!banner) return;
    banner.classList.toggle("cover-fit", fit);
    const img = banner.querySelector("img");
    if (img) {
      img.style.objectPosition = "center " + position + "%";
      if (fit) coverTone(banner, img);
    }
  };
  const text = L("\u5782\u76F4\u4F4D\u7F6E", "Vertical position");
  const slider = input(p.position ?? 50, text, (v) => show(false, Number(v)), { type: "range", min: 0, max: 100 });
  const controls = div("cover-vertical", label(text), slider);
  const choices = div("cover-choices");
  const sync = () => {
    const fit = mode === "fit";
    for (const child of choices.children) child.setAttribute("aria-pressed", String(child.getAttribute("data-mode") === (mode || "fill")));
    controls.hidden = fit;
    slider.disabled = fit;
    show(fit, Number(slider.value));
  };
  const options = [["fill", L("\u94FA\u6EE1\u6A2A\u5E45", "Fill banner")], ["fit", L("\u5B8C\u6574\u663E\u793A", "Fit image")]];
  for (const [value, name] of options) {
    const b = btn(null, name, () => {
      mode = value;
      sync();
    }, "btn small");
    b.dataset.mode = value;
    choices.append(b);
  }
  sync();
  pop(pos(button), [label(L("\u5C01\u9762\u663E\u793A", "Page cover")), choices, controls, btn(null, L("\u4FDD\u5B58\u4F4D\u7F6E", "Save position"), () => {
    const live = current();
    if (!live) return;
    dismiss();
    change(title(live), () => {
      if (mode !== "fit") live.position = Number(slider.value);
      if (mode) live.coverMode = mode;
      else delete live.coverMode;
    }, true, live, "", "page");
  }, "btn primary wide-btn")], { width: 292, align: "center", close: () => show(p.coverMode === "fit", p.position ?? 50) });
}
function coverView(p, mini = false) {
  const cover = p.cover;
  if (!cover || cover.asset && mediaKind(cover) === "file") return null;
  const wrap = div(mini ? "mini-cover" : "cover");
  if (cover.preset != null) wrap.style.background = covers[cover.preset] || covers[0];
  else {
    const node = previewNode(cover, "image", { eager: !mini });
    node.style.objectPosition = "center " + (p.position ?? 50) + "%";
    if (!mini && node instanceof HTMLImageElement) {
      if (p.db) wrap.classList.add("record-cover");
      wrap.classList.toggle("cover-fit", p.coverMode === "fit");
      node.addEventListener("load", () => coverTone(wrap, node));
      node.setAttribute("role", "button");
      node.setAttribute("aria-label", L("\u67E5\u770B\u5B8C\u6574\u5C01\u9762", "View full cover"));
      node.tabIndex = 0;
      node.onclick = (e) => {
        stop(e);
        lightbox(cover, 0, "image", node);
      };
      node.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") {
          stop(e);
          node.click();
        }
      };
    }
    wrap.append(node);
  }
  if (!mini && canStylePage(p)) {
    const replace = btn(null, L("\u66F4\u6362\u5C01\u9762", "Change cover"), (_e, b) => coverMenu(p, b), "btn small");
    const adjust = btn(null, L("\u8C03\u6574\u4F4D\u7F6E", "Reposition"), (_e, b) => adjustCover(p, wrap, b), "btn small");
    wrap.append(div("cover-actions", replace, cover.preset == null ? adjust : null));
  }
  return wrap;
}
function backlinks(p) {
  const doc = S.doc;
  if (!doc || doc.pages[p.id] !== p || !hasPageAccess(p)) return [];
  const indexed = S.team?.searchIndex?.incoming(p.id);
  if (indexed) return indexed.filter((other) => doc.pages[other.id] === other && hasPageAccess(other));
  return pages(doc).filter((other) => {
    if (other.id === p.id || !hasPageAccess(other)) return false;
    const refers = (html) => !!html && (html.includes("#/" + p.id) || html.includes("data-ref=")) && [...html.matchAll(/(?:#\/|data-ref=["'])([\w-]+)/g)].some((hit) => hit[1] === p.id);
    if (other.blocks.some((b) => b.page === p.id || refers(b.html) || b.cells?.some((row) => row.some(refers)))) return true;
    const db = other.db ? doc.dbs[other.db] : void 0;
    return Boolean(db?.columns.some((c) => {
      if (c.type !== "relation") return false;
      const val = other.props[c.id];
      return Array.isArray(val) ? val.includes(p.id) : val === p.id;
    }));
  });
}
function backlinkMenu(p) {
  const session = sessionOwner();
  return () => {
    if (!session()) return [];
    const current = viewOwner();
    return backlinks(p).map((dest) => item(pageIcon(dest), title(dest), () => {
      const live = S.doc?.pages[dest.id];
      if (current() && live && hasPageAccess(live)) S.navigate(live);
    }));
  };
}
const commentLabel = (p) => S.team && S.team.role(p) < 2 ? L("\u67E5\u770B\u8BC4\u8BBA", "View comments") : L("\u6DFB\u52A0\u8BC4\u8BBA", "Add comment");
function mobilePageActions(p, r) {
  const back = backlinks(p), links = backlinkMenu(p);
  return [
    back.length ? item("arrowUpRight", back.length + L(" \u4E2A\u53CD\u5411\u94FE\u63A5", " backlinks"), () => pop(r, [
      label(L("\u94FE\u63A5\u5230\u6B64\u9875\u9762", "Links to this page")),
      links()
    ], { sheet: true })) : null,
    canStylePage(p) && !p.cover ? item("image", L("\u6DFB\u52A0\u5C01\u9762", "Add cover"), () => coverMenu(p, r)) : null,
    !S.team ? item("comment", commentLabel(p), () => comments(p)) : null
  ];
}
function pageHeader(p, _options = {}) {
  const root = div("page-header");
  if (p.icon) root.append(canStylePage(p) ? btn(null, p.icon, (_e, t) => emoji(p, t), "page-emoji", L("\u66F4\u6362\u56FE\u6807", "Change icon")) : span("page-emoji", p.icon));
  const back = backlinks(p), links = backlinkMenu(p);
  const buttons = div(
    "doc-options",
    back.length ? btn("arrowUpRight", back.length + L(" \u4E2A\u53CD\u5411\u94FE\u63A5", " backlinks"), (_e, b) => pop(b, [label(L("\u94FE\u63A5\u5230\u6B64\u9875\u9762", "Links to this page")), links()]), "btn small subtle") : null,
    canStylePage(p) && !p.icon ? btn("smile", L("\u6DFB\u52A0\u56FE\u6807", "Add icon"), (_e, t) => emoji(p, t), "btn small subtle") : null,
    canStylePage(p) && !p.cover ? btn("image", L("\u6DFB\u52A0\u5C01\u9762", "Add cover"), (_e, t) => coverMenu(p, t), "btn small subtle") : null,
    btn("comment", commentLabel(p), () => comments(p), "btn small subtle")
  );
  const placeholder = p.database ? L("\u65B0\u6570\u636E\u5E93", "New database") : L("\u672A\u547D\u540D", "New page");
  function syncTitle() {
    if (!titleEl.isConnected || p.locked || S.doc?.pages[p.id] !== p || isComposingInput(titleEl)) return;
    const next = (titleEl.textContent || "").replace(/[\r\n]/g, "");
    const marks = typingMarks(titleEl);
    if (next === p.title) return;
    const dbId2 = p.blocks[0]?.db;
    const db2 = p.database && dbId2 ? S.doc?.dbs[dbId2] : void 0;
    const rename = db2 && db2.page === p.id && canDescribeDatabase(p, db2);
    typing(p, p.id + "-title", rename ? () => {
      p.title = next;
      db2.title = next;
    } : { title: next }, "page", marks);
    $$('[data-page="' + p.id + '"] .page-open>.truncate').forEach((x) => {
      x.textContent = title(p);
      x.parentElement?.setAttribute("aria-label", title(p));
    });
    if (p.id === S.pageId) {
      document.title = windowTitle(title(p), activeWorkspaceName());
      const last = $(".breadcrumb .crumb:last-child .truncate");
      if (last) {
        last.textContent = title(p);
        last.parentElement?.setAttribute("aria-label", title(p));
      }
    }
  }
  const titleEl = h("h1", {
    class: "page-title",
    role: "textbox",
    "aria-readonly": p.locked ? "true" : null,
    "aria-label": L("\u9875\u9762\u6807\u9898", "Page title"),
    dir: "auto",
    contenteditable: p.locked ? "false" : "plaintext-only",
    "data-placeholder": placeholder,
    oninput: syncTitle,
    oncompositionend: syncTitle,
    onblur: () => {
      if (!titleEl.textContent) titleEl.replaceChildren();
    },
    onkeydown: (e) => {
      if (p.locked || e.isComposing || e.keyCode === 229 || !["Enter", "ArrowDown"].includes(e.key)) return;
      stop(e);
      const first = p.blocks[0];
      if (p.database) {
        S.addRow?.(p, first);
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
      if (p.locked || !titleEl.isConnected || S.doc?.pages[p.id] !== p) return;
      const clip = e.clipboardData;
      if (!clip) return;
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
        change(title(p), () => p.blocks.unshift(...more), true, p, "", "page");
        focusBlock(p, more.at(-1));
      }
    }
  }, p.title);
  titleEl.addEventListener("ink:composition-recovered", syncTitle);
  root.append(buttons, titleEl);
  const dbId = p.blocks[0]?.db;
  const db = p.database && dbId ? S.doc?.dbs[dbId] : void 0;
  if (db?.description) {
    const editable2 = () => db.page === p.id && canDescribeDatabase(p, db);
    const sync = (e) => {
      const target = e.target;
      if (!(target instanceof HTMLElement) || isComposingInput(target) || target.innerText === db.description) return;
      if (!editable2()) {
        target.textContent = db.description || "";
        return;
      }
      typing(p, db.id + "-description", () => db.description = target.innerText, "workspace");
    };
    root.append(h("div", {
      class: "db-description",
      "data-description-db": db.id,
      contenteditable: editable2() ? "plaintext-only" : "false",
      oninput: sync,
      oncompositionend: sync
    }, db.description));
  }
  const existing = p.comments?.filter((c) => !c.resolved && !c.block);
  if (existing?.length) root.append(btn("comment", existing.length + L(" \u6761\u8BC4\u8BBA", " comments"), () => comments(p), "btn small subtle"));
  return root;
}
function emptyPageOptions(p) {
  const teamChoices = (S.team?.emptyChoices(p) || []).filter(isStarterChoice);
  const choices = [
    ...teamChoices,
    ...canEditStructure(p) ? [["table", L("\u6570\u636E\u5E93", "Database"), () => {
      const doc = S.doc;
      if (!doc || !canEditStructure(p)) return;
      change(title(p), () => {
        p.database = true;
        p.full = true;
        p.blocks = [createDB(doc, p, p.title, [col("title", L("\u540D\u79F0", "Name")), col("multi", L("\u6807\u7B7E", "Tags"))], [newView("table", L("\u8868\u683C", "Table"))])];
      }, true, p);
    }]] : [],
    ["image", L("\u56FE\u7247", "Image"), () => insertKind(p, p.blocks[0], "image")],
    ["video", L("\u89C6\u9891", "Video"), () => insertKind(p, p.blocks[0], "video")],
    ...!S.team?.public ? [
      ["upload", L("\u5BFC\u5165", "Import"), () => S.importFiles?.(p)],
      ["book", L("\u6A21\u677F\u4E2D\u5FC3", "Templates"), () => templateGallery(p)]
    ] : []
  ];
  const activate = (fn) => {
    if (!choicesEl.isConnected || S.doc?.pages[p.id] !== p || S.team && !S.team.canEdit(p)) return;
    const body = choicesEl.previousElementSibling;
    const field = body?.querySelector(".rich");
    if (!isBlankStarterPage(p) || field && (isComposingInput(field) || field.textContent)) {
      choicesEl.hidden = true;
      toast(L("\u9875\u9762\u5DF2\u6709\u5185\u5BB9\uFF0C\u5DF2\u4FDD\u7559\u6B63\u6587", "Page content has changed. Your text was kept."));
      return;
    }
    fn();
  };
  const choicesEl = div(
    "starter",
    label(L("\u5F00\u59CB\u4F7F\u7528", "Get started with")),
    div("cluster", choices.map(([ic, text, fn]) => btn(ic, text, () => activate(fn), "btn starter-btn")))
  );
  return choicesEl;
}
function documentView(p, peek = false) {
  if (S.team?.bodyPending?.(p.id)) {
    S.team.requestPage?.(p.id);
    return h(
      "article",
      { class: "doc loading-doc", "data-doc": p.id, "data-loading-page": p.id, "aria-busy": "true" },
      div(
        "page-content",
        div("page-title", title(p)),
        div("muted", L("\u6B63\u5728\u52A0\u8F7D\u9875\u9762\u5185\u5BB9\u2026", "Loading page\u2026")),
        div("loading-lines", span(""), span(""), span(""))
      )
    );
  }
  if (!peek) S.team?.requestPage?.(p.id);
  const root = h("article", { class: "doc" + (p.columnLayout ? " column-layout" : "") + (p.full || p.database ? " full" : "") + (p.small ? " compact" : "") + (p.icon ? " with-icon" : "") + (p.cover ? " with-cover" : "") + (p.database ? " full-db" : "") + (p.locked ? " locked" : "") + (peek ? " peek-doc" : "") + " font-" + pageFont(p.font), "data-doc": p.id });
  const header = pageHeader(p, { peek });
  if (p.notionLayout) root.classList.add("notion-layout");
  if (p.showcase) root.classList.add("showcase");
  const content = div("page-content", header);
  if (p.template) content.prepend(div("template-banner", icon("page"), L("\u6B63\u5728\u7F16\u8F91\u6570\u636E\u5E93\u6A21\u677F", "Editing a database template")));
  const db = p.db ? S.doc?.dbs[p.db] : void 0;
  if (db) {
    root.classList.add("record-doc");
    const propsNode = S.rowProperties?.(p, db);
    if (propsNode instanceof Node) content.append(propsNode);
    if (p.notionLayout) content.append(div(
      "record-discussion",
      span("", L("\u8BA8\u8BBA", "Discussion")),
      btn("comment", commentLabel(p), () => comments(p), "btn subtle")
    ));
  }
  const body = renderBlocks(p);
  content.append(body);
  if (isBlankStarterPage(p) && !readingOnly(p)) {
    const choices = emptyPageOptions(p);
    body.addEventListener("input", () => {
      choices.hidden = !!$(".rich", body)?.textContent || !isBlankStarterPage(p);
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
      const dt = e.dataTransfer;
      if (!dt?.types?.includes("Files") && !dt?.files?.length) return;
      stop(e);
      dt.dropEffect = "none";
    };
  } else if (!p.locked) {
    root.ondragover = (e) => {
      if (e.dataTransfer?.types.includes("Files")) {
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
    if (e.defaultPrevented || e.target instanceof Element && e.target.closest("input,textarea,[contenteditable],#dialog,#pop,.db-cell,.bl-pane,.bl-inline-writer")) return;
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
    const anchor = picked && picked.page === p.id && picked.ids.length ? byId(p, picked.ids.at(-1)) : null;
    S.releaseBlocks?.();
    const anchorIdx = anchor && p.blocks.includes(anchor) ? blockSubtreeEnd(p.blocks, p.blocks.indexOf(anchor)) : -1;
    const canLocalPaste = !copied.some((x) => x.columns) && (anchorIdx >= 0 && !anchor?.columns && !anchor?.depth || anchorIdx < 0 && p.blocks.length > 1);
    const pasteAt = anchorIdx >= 0 ? anchorIdx : p.blocks.length;
    const applyDocPaste = () => {
      if (anchor && p.blocks.includes(anchor)) {
        const idx = p.blocks.indexOf(anchor), after = blockSubtreeEnd(p.blocks, idx), depth = anchor.depth || 0;
        const selected = new Set(picked?.ids);
        const whole = anchor.columns && p.blocks.every((x) => x.columns !== anchor.columns || selected.has(x.id));
        if (!whole && (depth || anchor.columns)) {
          for (const x of copied) {
            clearSlot(x);
            x.depth = clamp(depth + (x.depth || 0), 0, 8);
            if (anchor.columns) inheritSlot(x, anchor);
          }
        }
        p.blocks.splice(after, 0, ...copied);
      } else if (p.blocks.length === 1 && p.blocks[0].type === "text" && !plain(p.blocks[0].html) && !p.blocks[0].columns) {
        p.blocks.splice(0, 1, ...copied);
      } else {
        p.blocks.push(...copied);
      }
      normalizeColumnGroups(p.blocks);
    };
    if (canLocalPaste) editParagraphs(p, pasteAt, 0, copied, applyDocPaste, void 0, "page");
    else change(title(p), applyDocPaste, true, p, "", "page");
    const last = copied.at(-1);
    if (last) focusBlock(p, last);
  });
}
export {bindCommandSearch, blockShortcutPrefix, canInsertAt, chartTypeForQuery, columnPlacement, configureView, coverView, documentView, focusBlock, jumpTo, pageHeader, placeBlocks, renderBlocks, repaintParagraphHistory, resetJumpReveals, setupEditor, singleHeading, singleLineShortcut, slashChoices}
