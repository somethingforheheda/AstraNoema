// Auto-generated from web/editor-commands.ts by ops/web-build.ts. Do not edit directly.
const SLASH_SHORTCUTS = {
  h1: "#",
  h2: "##",
  h3: "###",
  todo: "[]",
  bullet: "-",
  number: "1.",
  toggle: ">",
  quote: '"',
  callout: "!",
  divider: "---",
  code: "```"
};
const SLASH_NAMES = {
  h1: "\u6807\u9898 1",
  h2: "\u6807\u9898 2",
  h3: "\u6807\u9898 3",
  page: "\u9875\u9762"
};
const SLASH_GROUPS = {
  suggestions: ["\u5EFA\u8BAE", "Suggestions"],
  basic: ["\u57FA\u672C\u533A\u5757", "Basic blocks"],
  database: ["\u6570\u636E\u5E93", "Databases"],
  media: ["\u5A92\u4F53", "Media"],
  advanced: ["\u9AD8\u7EA7\u533A\u5757", "Advanced blocks"],
  ai: ["AI", "AI"]
};
const COMMAND_CHARS = {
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
const BASE_COMMAND_PREFIXES = {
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
  chart: ["tubiao", "tb"],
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
const DEFAULT_SUGGESTIONS = [
  "meeting",
  "bookmark",
  "h2",
  "page",
  "todo",
  "table",
  "bullet"
];
function commandTerm(text) {
  return text.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, "");
}
function commandQuery(text) {
  return commandTerm(text).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[\u3400-\u9fff]/g, (ch) => COMMAND_CHARS[ch] || ch);
}
function bindCommandSearch(field, update, keyboard) {
  field.addEventListener("input", (e) => {
    if (!("isComposing" in e && e.isComposing)) update(field.value);
  });
  field.addEventListener("compositionend", () => update(field.value));
  field.addEventListener("keydown", (e) => {
    keyboard(e);
  });
}
function guardSlashAccept(key, isComposingInput, stopEvent, win = window) {
  const clear = () => {
    win.removeEventListener("keydown", guard, true);
    win.removeEventListener("keyup", release, true);
    win.removeEventListener("blur", clear);
  };
  const release = (e) => {
    if (e.key === key) clear();
  };
  const guard = (e) => {
    if (e.key !== key) return;
    if (!e.repeat) {
      clear();
      return;
    }
    if (!e.isComposing && e.keyCode !== 229 && !isComposingInput(e.target)) stopEvent(e);
  };
  win.addEventListener("keydown", guard, true);
  win.addEventListener("keyup", release, true);
  win.addEventListener("blur", clear);
}
function slashAnchor(el) {
  const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
  if (!text?.textContent) return void 0;
  const range = document.createRange();
  range.setStart(text, 0);
  range.setEnd(text, 1);
  const rect = range.getBoundingClientRect();
  if (rect.height) return rect;
  return void 0;
}
function createEditorCommands(host) {
  const builtins = Object.entries(host.blockTypes).map(([id, spec]) => {
    const [iconName = "", zh = "", en = "", hint = "", other = ""] = spec;
    const group = host.isDatabaseCommand(id) || id === "linked" ? "database" : host.mediaTypes.includes(id) || ["bookmark", "clock", "month", "embed"].includes(id) ? "media" : ["toc", "columns", "columns3", "columns4", "columns5", "columns6", "date", "link", "code"].includes(id) ? "advanced" : "basic";
    return {
      id,
      icon: id === "page" ? "page" : iconName,
      zh: SLASH_NAMES[id] || zh,
      en,
      aliases: [zh, hint, other].join(" "),
      group,
      shortcut: SLASH_SHORTCUTS[id]
    };
  });
  const commandPrefixes = { ...BASE_COMMAND_PREFIXES };
  if (host.extraPrefixes) {
    for (const [id, terms] of Object.entries(host.extraPrefixes)) {
      commandPrefixes[id] = [...commandPrefixes[id] ?? [], ...terms];
    }
  }
  let slash = null;
  const recentCommands = [];
  const literalSlashes = /* @__PURE__ */ new Set();
  const slashKey = (p, b) => p.id + "\0" + b.id;
  function markLiteralSlash(p, b) {
    const key = slashKey(p, b);
    literalSlashes.delete(key);
    if (literalSlashes.size >= 512) {
      const oldest = literalSlashes.values().next().value;
      if (oldest !== void 0) literalSlashes.delete(oldest);
    }
    literalSlashes.add(key);
  }
  function isLiteralSlash(e, p, b, text) {
    if (!literalSlashes.size) return false;
    const key = slashKey(p, b);
    if (!literalSlashes.has(key)) return false;
    const fresh = text.length === 1 && e.data === text && (e.type === "compositionend" || Boolean(e.inputType?.startsWith("insert")));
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
    const choices = [...builtins, ...extras].filter(
      (c) => allowStructure || !host.isStructureCommand(c.id)
    );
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
    for (const id of /* @__PURE__ */ new Set([...recent, ...DEFAULT_SUGGESTIONS])) {
      const c = lookup.get(id);
      if (c) suggested.push(c);
      if (suggested.length === 4) break;
    }
    return Object.keys(SLASH_GROUPS).map((group) => ({
      group,
      rows: group === "suggestions" ? suggested : choices.filter((c) => c.group === group)
    })).filter((g) => g.rows.length > 0);
  }
  function slashMenu(p, b, target, filter = "", fromTyping = false) {
    if (fromTyping && slash?.el === target && slash.update && slash.box.isConnected) {
      slash.update(filter);
      return;
    }
    const lookup = fromTyping ? null : host.input("", host.L("\u8F93\u5165\u4EE5\u641C\u7D22", "Type to search"), null, { autocomplete: "off" });
    const field = lookup || target;
    const extras = host.getSlashExtras(p, b, fromTyping);
    const choices = (value) => slashChoices(value, extras, host.canEditStructure(p), recentCommands);
    const list = host.h("div", {
      id: "block-choices",
      class: "slash-items",
      role: "listbox",
      "aria-label": host.L("\u63D2\u5165\u533A\u5757", "Insert block")
    });
    const close = () => {
      host.dismiss("escape");
      if (fromTyping && target.isConnected) target.focus({ preventScroll: true });
    };
    const footer = host.btn(
      null,
      [host.span("", host.L("\u5173\u95ED\u83DC\u5355", "Close menu")), host.grow(), host.span("slash-key", "esc")],
      close,
      "slash-close"
    );
    let box = null;
    let query = filter;
    let buttons = [];
    let active = null;
    const fade = () => {
      list.classList.toggle("has-more", list.scrollTop + list.clientHeight + 1 < list.scrollHeight);
    };
    const sizeWatch = typeof ResizeObserver === "function" ? new ResizeObserver(fade) : null;
    list.onscroll = fade;
    function activate(node, scroll = false) {
      if (!node || node === active) return;
      active?.classList.remove("current");
      active?.setAttribute("aria-selected", "false");
      active = node;
      active.classList.add("current");
      active.setAttribute("aria-selected", "true");
      field.setAttribute("aria-activedescendant", active.id);
      if (scroll) active.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    const live = () => Boolean(box && box === document.querySelector("#pop > .slash-menu"));
    const leftQuery = () => fromTyping && document.activeElement === target && (!getSelection()?.isCollapsed || host.offsetOf(target) !== (target.textContent || "").length);
    function checkSelection() {
      if (live() && !host.isComposingInput(target) && leftQuery()) host.dismiss();
    }
    function checkFocus(e) {
      const focusNode = e.target instanceof Node ? e.target : null;
      if (live() && (!focusNode || !target.contains(focusNode) && !box?.contains(focusNode))) {
        host.dismiss();
      }
    }
    function execute(c, chosen) {
      if (!live() || !list.contains(chosen) || host.isComposingInput(field)) return;
      host.dismiss();
      if (!target.isConnected || !host.blockEditable(p, b) || leftQuery()) return;
      const currentText = target.textContent || "";
      if (fromTyping && (!/^[/／]/.test(currentText) || currentText.slice(1) !== query)) return;
      if (fromTyping) markLiteralSlash(p, b);
      const onInserted = () => {
        if (fromTyping) literalSlashes.delete(slashKey(p, b));
        rememberCommand(c.id);
      };
      if (c.run) {
        c.run(onInserted);
        return;
      }
      const opts = {
        replace: fromTyping,
        below: !fromTyping && Boolean(host.plain(b.html)),
        onInserted
      };
      if (fromTyping) opts.source = { type: b.type, html: b.html };
      if (c.id === "chart") opts.chart = host.resolveChartType(query);
      host.insertKind(p, b, c.id, opts);
    }
    function populate(groups) {
      const nodes2 = document.createDocumentFragment();
      const destination = groups.some(
        (g) => g.rows.some((c) => /^columns[3-6]?$/.test(c.id))
      ) ? host.columnPlacement(p.blocks, b) : null;
      const locationHint = !destination ? "" : destination.kind === "columns" ? host.L("\u5728\u5F53\u524D\u5206\u680F\u4E0B\u65B9", "Below these columns") : destination.kind === "tree" ? host.L("\u5728\u6574\u7EC4\u5185\u5BB9\u4E0B\u65B9", "Below this group") : host.L("\u5728\u5F53\u524D\u5757\u4E0B\u65B9", "Below this block");
      buttons = [];
      active = null;
      field.removeAttribute("aria-activedescendant");
      for (const { group, rows } of groups) {
        const pair = SLASH_GROUPS[group];
        const groupTitle = group === "matches" || !pair ? "" : host.L(pair[0], pair[1]);
        const section = host.h("div", {
          class: "slash-group",
          role: "group",
          "data-group": group,
          "aria-label": groupTitle || null
        });
        if (groupTitle) section.append(host.label(groupTitle));
        for (const c of rows) {
          const name = c.id === "meeting" && group === "suggestions" ? host.L("\u901F\u8BB0\u5458", "Meeting notes") : host.L(c.zh, c.en);
          const glyph = host.icon(c.icon, 18);
          glyph.classList.add("block-type-icon");
          const where = locationHint && /^columns[3-6]?$/.test(c.id) ? host.span("slash-location truncate", locationHint) : null;
          const suffix = where || (c.shortcut ? host.span("slash-key", c.shortcut) : null);
          const choice = host.item(glyph, name, (_e, node) => execute(c, node), suffix, "slash-item keep");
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
      if (!buttons.length) {
        nodes2.append(host.div("slash-empty", host.L("\u6CA1\u6709\u5339\u914D\u7684\u533A\u5757", "No matching blocks")));
      }
      list.replaceChildren(nodes2);
      list.scrollTop = 0;
      activate(buttons[0] ?? null);
    }
    function hint() {
      if (fromTyping && !query && /^[/／]$/.test(target.textContent || "")) {
        target.dataset.slashHint = host.L("\u8F93\u5165\u4EE5\u641C\u7D22", "Type to search");
      } else {
        delete target.dataset.slashHint;
      }
    }
    function update(value) {
      if (value === query) {
        hint();
        return;
      }
      query = value;
      const groups = choices(value);
      if (!groups.length && fromTyping) {
        host.dismiss();
        return;
      }
      hint();
      populate(groups);
      box?.reposition?.();
      fade();
    }
    function keyboard(e) {
      if (!live() || e.isComposing || e.keyCode === 229 || host.isComposingInput(field)) return false;
      if (leftQuery()) {
        host.dismiss();
        return false;
      }
      if (e.key === "Escape") {
        host.stop(e);
        close();
        return true;
      }
      if (!buttons.length) return false;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        host.stop(e);
        const currentIdx = active ? buttons.indexOf(active) : -1;
        const next = (currentIdx + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
        activate(buttons[next] ?? null, true);
      } else if (e.key === "Enter" || e.key === "Tab" && fromTyping && !e.shiftKey) {
        host.stop(e);
        if (!e.repeat && active) {
          guardSlashAccept(e.key, host.isComposingInput, host.stop);
          active.click();
        }
      } else {
        return false;
      }
      return true;
    }
    const initial = choices(query);
    if (!initial.length && fromTyping) {
      host.dismiss();
      return;
    }
    const nodes = [];
    if (lookup) {
      nodes.push(host.div("slash-search", host.icon("search", 17), lookup));
      bindCommandSearch(lookup, update, keyboard);
    }
    nodes.push(list, footer);
    list.onpointermove = (e) => {
      if (e.pointerType !== "touch" && e.target instanceof Element) {
        activate(e.target.closest(".slash-item"));
      }
    };
    for (const el of [list, footer]) {
      el.onmousedown = (e) => {
        if (e.target instanceof Element && e.target.closest("button")) e.preventDefault();
      };
    }
    populate(initial);
    box = host.pop(target, nodes, {
      sheet: !fromTyping,
      cls: "slash-menu",
      width: 326,
      focus: lookup,
      arrows: false,
      vertical: true,
      minVertical: fromTyping ? 126 : 170,
      anchorRect: fromTyping ? () => slashAnchor(target) : void 0,
      close: (reason) => {
        if (reason === "escape" && (fromTyping || /^[/／]/.test(host.plain(b.html)))) {
          markLiteralSlash(p, b);
        }
        document.removeEventListener("focusin", checkFocus, true);
        document.removeEventListener("selectionchange", checkSelection);
        sizeWatch?.disconnect();
        delete target.dataset.slashHint;
        field.removeAttribute("aria-activedescendant");
        field.removeAttribute("aria-controls");
        if (slash?.box === box) slash = null;
      }
    });
    document.addEventListener("focusin", checkFocus, true);
    if (fromTyping) document.addEventListener("selectionchange", checkSelection);
    sizeWatch?.observe(list);
    fade();
    box.setAttribute("aria-label", host.L("\u63D2\u5165\u533A\u5757", "Insert block"));
    field.setAttribute("aria-controls", list.id);
    const currentActive = () => active;
    const selected = currentActive();
    if (selected) field.setAttribute("aria-activedescendant", selected.id);
    hint();
    if (fromTyping) slash = { el: target, box, keyboard, update };
  }
  function mention(p, _b, el, match) {
    const q = (match[1] || "").toLowerCase();
    const targets = host.getMentionPages(p, q).slice(0, 16);
    let range = null;
    const extra = host.getMentionItems(p, q, (who) => {
      if (!range || !el.isConnected || !range.startContainer.isConnected) return;
      el.focus();
      if (who.id) {
        host.wrapRange(
          el,
          range,
          "span",
          { "data-person": who.id, class: "bl-user-mention", contenteditable: "false" },
          "@" + who.name
        );
        document.execCommand("insertText", false, " ");
      } else {
        host.restoreRange(range);
        document.execCommand("delete");
        if (typeof who.run === "function") who.run();
      }
    });
    if (!targets.length && !extra.length) {
      host.dismiss();
      return;
    }
    range = host.saveRange();
    if (!range || range.startContainer.nodeType !== 3 || range.startOffset < match[0].length) return;
    range.setStart(range.startContainer, range.startOffset - match[0].length);
    const activeRange = range;
    const list = targets.map(
      (dest) => host.item(host.pageIcon(dest), host.title(dest), () => {
        el.focus();
        host.wrapRange(
          el,
          activeRange,
          "a",
          { href: host.locationFor(dest), "data-ref": dest.id, class: "mention" },
          host.title(dest)
        );
        document.execCommand("insertText", false, " ");
      })
    );
    const box = host.pop(
      host.pos(activeRange),
      [extra, targets.length ? host.label(host.L("\u63D0\u53CA\u9875\u9762", "Mention a page")) : null, list],
      {
        width: 310,
        close: () => {
          if (slash?.box === box) slash = null;
        },
        arrows: false
      }
    );
    host.querySelector(".item", box)?.classList.add("current");
    slash = { el, box };
  }
  function commandKeys(e, el) {
    if (!slash || slash.el !== el || !host.hasPop()) return false;
    if (e.isComposing || e.keyCode === 229 || host.isComposingInput(el) || host.isComposingInput(e.target)) {
      return false;
    }
    if (slash.keyboard) return slash.keyboard(e);
    const items = host.querySelectorAll(".item", slash.box);
    const chosen = host.querySelector(".current", slash.box) || items[0] || null;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      host.stop(e);
      const i = chosen ? items.indexOf(chosen) : -1;
      chosen?.classList.remove("current");
      const next = items.length ? items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length] : void 0;
      next?.classList.add("current");
      next?.scrollIntoView({ block: "nearest" });
    } else if ((e.key === "Enter" || e.key === "Tab") && chosen) {
      host.stop(e);
      chosen.click();
    } else if (e.key === "Escape") {
      host.stop(e);
      host.dismiss("escape");
    } else {
      return false;
    }
    return true;
  }
  function isOpenFor(el) {
    return slash?.el === el;
  }
  function dismissIfFor(el) {
    if (slash?.el === el) host.dismiss();
  }
  return {
    slashChoices,
    slashMenu,
    mention,
    commandKeys,
    markLiteralSlash,
    isLiteralSlash,
    isOpenFor,
    dismissIfFor
  };
}
export {bindCommandSearch, commandQuery, commandTerm, createEditorCommands, guardSlashAccept, slashAnchor}
