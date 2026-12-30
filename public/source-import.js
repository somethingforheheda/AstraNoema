// Auto-generated from web/source-import.ts by ops/web-build.ts. Do not edit directly.
import {captureArticle, readHighlights, planSource, previousArticle, sourceByteLimit, sourceKey, sourceRole, sourceURL, sourceConflict} from './source-reader.js'
import {openReceipt} from './import-receipt.js'
import {readUtf8Text} from './transfer-checks.js'
import {S, change, flush, hasPageAccess, sessionOwner} from './state.js'
import {trashed} from './model.js'
import {btn, closeModal, div, field, grow, h, input, L, modal, modalHead, note, pickFiles, select, toast} from './ui.js'
const notReady = () => Error(L("\u8BF7\u5148\u786E\u8BA4\u767B\u5F55\u3001\u8054\u7F51\u548C\u4FDD\u5B58\u72B6\u6001\uFF0C\u518D\u7EE7\u7EED\u5BFC\u5165\u3002", "Check your session, connection and saved changes before continuing."));
const stale = () => new DOMException("Cancelled", "AbortError");
const sourcePath = () => JSON.stringify([location.origin, S.team ? ["team", S.team.info.workspace?.id || "", S.team.info.user.id] : [S.store?.private ? "server" : "browser", window.boundlessPath || ""]]);
function verifyPage(p, key, pending = false) {
  const { doc, team } = S;
  if (!doc) throw notReady();
  if (trashed(doc, p) || !hasPageAccess(p) || team && (!team.info.owners[p.id] || team.role(p) !== 5 || team.info.areas[p.id] !== "mine" || !pending && team.bodyPending?.(p.id))) throw sourceConflict();
  if (team && sourceRole(p.id, key) === "notes") {
    const published = team.info.published;
    const outgoing = team.info.outgoing;
    if (!team.canEdit(p) || outgoing?.[p.id] || (published?.[p.id] || 0) > Date.now())
      throw Error(L("\u6279\u6CE8\u9875\u5DF2\u5171\u4EAB\u6216\u4E0D\u53EF\u7F16\u8F91\u3002\u8BF7\u5148\u6838\u5BF9\u6743\u9650\uFF0C\u5DF2\u4FDD\u5B58\u7684\u6279\u6CE8\u4FDD\u6301\u4E0D\u53D8\u3002", "The notes page is shared or not editable. Check permissions first. Your notes are unchanged."));
  }
}
function sourcePages(key) {
  if (!S.doc) throw notReady();
  const pages = Object.values(S.doc.pages).filter((p) => sourceRole(p.id, key));
  for (const p of pages) verifyPage(p, key);
  return pages.sort((a, b) => a.id.localeCompare(b.id));
}
async function completePages(check, ids) {
  const ready = S.team?.waitForPages?.(ids);
  if (ready && !await ready) throw notReady();
  check();
}
async function readSources(keys, check) {
  check();
  if (!S.team?.bodyPending) return;
  const wanted = new Map(keys.map((key) => [key.slice(0, 32), key]));
  const pending = [];
  for (const p of Object.values(S.doc.pages)) {
    if (!p.id.startsWith("sv1") && !p.id.startsWith("sn1")) continue;
    const key = wanted.get(p.id.slice(3, 35));
    if (!key) continue;
    verifyPage(p, key, true);
    if (S.team.bodyPending(p.id)) pending.push(p.id);
  }
  for (let i = 0; i < pending.length; i += 128) await completePages(check, pending.slice(i, i + 128));
}
async function previewSource(source, key, check, citation) {
  check();
  const pages = sourcePages(key), before = JSON.stringify(pages);
  const plan = await planSource(source, key, pages, citation);
  check();
  if (JSON.stringify(sourcePages(key)) !== before) throw sourceConflict();
  return { source, key, before, plan };
}
async function commitSource(preview, check) {
  const { key, before, plan: { notebook, snapshot, citations, insertAt } } = preview;
  const assertCurrent = () => {
    check();
    if (S.status !== "saved" || S.disconnected) throw notReady();
    const pages = sourcePages(key);
    if (JSON.stringify(pages) !== before) throw sourceConflict();
    if (snapshot && Object.hasOwn(S.doc.pages, snapshot.id)) throw sourceConflict();
    return pages;
  };
  const store = S.store, team = S.team;
  const scope = team ? await team.importScope?.() : store?.local ? {
    db: store.local,
    store: "workspace",
    scope: sourcePath(),
    active: () => store === S.store && !S.team
  } : void 0;
  assertCurrent();
  const receipt = await openReceipt(scope && { ...scope, scope: scope.scope + "\0source-v1" }, key);
  const apply = async () => {
    const prior = receipt?.previous;
    if (prior && prior.phase !== "preparing") {
      const ids2 = await receipt.targets();
      const pages2 = assertCurrent();
      if (prior.root !== notebook.id || !ids2.length || ids2.some((id) => !pages2.some((p) => p.id === id))) throw sourceConflict();
    }
    const pages = assertCurrent();
    if (!citations && !snapshot) {
      if (prior?.phase === "submitted") await receipt?.committed();
      return;
    }
    const existing = pages.find((p) => p.id === notebook.id);
    if (!existing && Object.hasOwn(S.doc.pages, notebook.id)) throw sourceConflict();
    await receipt?.prepare(notebook.id);
    assertCurrent();
    const added = [...existing ? [] : [notebook.id], ...snapshot ? [snapshot.id] : []];
    const scope2 = !S.doc.home ? "workspace" : added.length ? { create: added } : "page";
    let applied = false;
    change(L("\u526A\u85CF\u4E0E\u6279\u6CE8", "Capture source and notes"), () => {
      const doc = S.doc;
      const live = doc.pages[notebook.id];
      if (live) {
        const count = notebook.blocks.length - live.blocks.length;
        live.blocks.splice(insertAt, 0, ...notebook.blocks.slice(insertAt, insertAt + count));
      } else doc.pages[notebook.id] = notebook;
      if (snapshot) doc.pages[snapshot.id] = snapshot;
      if (!doc.home) doc.home = notebook.id;
      applied = true;
    }, false, existing || null, "", scope2);
    if (!applied) throw notReady();
    const ids = [notebook.id, ...pages.filter((p) => p.id !== notebook.id).map((p) => p.id), ...snapshot ? [snapshot.id] : []];
    try {
      await receipt?.submitted(ids);
    } finally {
      await flush();
    }
    check();
    const confirmed = S.base?.pages[notebook.id];
    const savedIds = new Set(confirmed?.blocks.map((b) => b.id));
    if (S.status !== "saved" || !confirmed || snapshot && !S.base?.pages[snapshot.id] || notebook.blocks.some((b) => b.id.startsWith("sccite") && !savedIds.has(b.id))) throw notReady();
    await receipt?.committed();
  };
  if (receipt) await receipt.exclusive(apply);
  else await apply();
}
function summary(p) {
  const { snapshot, citations, corrections, additions, seen } = p.plan;
  if (!snapshot && !citations) return L("\u5DF2\u4FDD\u5B58\uFF0C\u65E0\u9700\u91CD\u590D\u5BFC\u5165", "Already saved");
  if (!snapshot) return L("\u590D\u7528\u539F\u6587\uFF0C\u65B0\u589E " + citations + " \u6761\u5F15\u7528", "Reuse source and add " + citations + " citations");
  if (p.source.kind === "article") return L("\u4FDD\u5B58 " + p.source.parts.length + " \u6BB5\u539F\u6587", "Save " + p.source.parts.length + " source paragraphs");
  return L("\u65B0\u589E " + additions + " \u6761\uFF0C\u8BA2\u6B63 " + corrections + " \u6761\uFF0C\u5DF2\u6709 " + seen + " \u6761", additions + " new, " + corrections + " corrected, " + seen + " existing");
}
function textarea(label, placeholder, rows) {
  const control = document.createElement("textarea");
  control.setAttribute("aria-label", label);
  return Object.assign(control, { className: "input", placeholder, rows });
}
function openPage(id, block) {
  const doc = S.doc, live = doc?.pages[id];
  if (!doc || !live || trashed(doc, live) || !hasPageAccess(live)) throw sourceConflict();
  S.navigate(live, { block });
}
function openSourceImport(file) {
  const owns = sessionOwner(), access = S.team?.access;
  if (S.team && (S.team.public || !S.team.canNew(null))) return;
  const caption = L("\u7F51\u9875\u526A\u85CF\u4E0E\u8BFB\u4E66\u6458\u5F55", "Web clips and highlights");
  const body = div("modal-body source-import-body"), footer = div("modal-foot");
  const status = div({ class: "source-import-status", role: "status", "aria-live": "polite" });
  const url = input("", "https://\u2026", null, { type: "url", maxlength: 4096, "aria-label": L("\u539F\u59CB\u7F51\u5740", "Source URL") });
  const heading = input("", L("\u672A\u586B\u5199\u65F6\u4F7F\u7528\u7F51\u7AD9\u540D\u79F0", "Defaults to the site name"), null, { maxlength: 512, "aria-label": L("\u6807\u9898", "Title") });
  const content = textarea(L("\u6B63\u6587", "Article text"), L("\u7C98\u8D34\u7F51\u9875\u6B63\u6587\u6216\u9009\u4E2D\u7684\u6587\u5B57", "Paste an article or a selection"), 5);
  const comment = textarea(L("\u4E2A\u4EBA\u6279\u6CE8", "Personal note"), L("\u5199\u4E0B\u4F60\u7684\u60F3\u6CD5\uFF0C\u53EF\u7559\u7A7A", "Add an optional note"), 2);
  const citation = input("1", L("\u6BB5\u843D\u7F16\u53F7", "Paragraph"), null, { type: "number", min: 1, step: 1 });
  const copy = h("input", { type: "checkbox" });
  const selected = div("source-import-passage");
  const example = div("source-import-selection", field(L("\u5F15\u7528\u7B2C\u51E0\u6BB5", "Cite paragraph"), citation), selected);
  const edit = div("source-import-form");
  let busy = false, cancelled = false, capture, previousId = "";
  const dialog = modal([modalHead(caption), body, footer], { title: caption, cls: "source-import", width: 552, focus: url, close: () => {
    cancelled = true;
  } });
  function check() {
    if (cancelled || !dialog.isConnected || !owns()) throw stale();
    if (!S.doc || S.team && (S.team.access !== access || S.team.paused || S.team.public || !S.team.info.canCreate)) throw notReady();
  }
  function message(text, error = false) {
    status.textContent = text;
    status.classList.toggle("failure", error);
  }
  async function task(run) {
    if (busy) return;
    try {
      check();
      busy = true;
      body.inert = true;
      footer.querySelectorAll("button").forEach((b) => {
        b.disabled = true;
      });
      message(L("\u6B63\u5728\u6838\u5BF9\u6765\u6E90\u2026", "Checking sources\u2026"));
      await run();
      if (!cancelled) message("");
    } catch (e) {
      if (cancelled || !dialog.isConnected || !owns()) return;
      message(e instanceof Error ? e.message : L("\u8BF7\u68C0\u67E5\u6587\u4EF6\u5E76\u91CD\u8BD5\u3002", "Check the file and retry."), true);
    } finally {
      busy = false;
      body.inert = false;
      footer.querySelectorAll("button").forEach((b) => {
        b.disabled = false;
      });
    }
  }
  function refreshSelection() {
    const parts = capture?.source.parts;
    const list = parts ? parts.map((b) => b.text) : content.value.split(/\r?\n/).map((v) => v.trim()).filter(Boolean);
    example.hidden = !list.length;
    citation.max = String(list.length);
    selected.textContent = list[Number(citation.value) - 1]?.slice(0, 500) || L("\u8BF7\u68C0\u67E5\u6BB5\u843D\u7F16\u53F7", "Check paragraph number");
  }
  function showCapture(result, fallback = "", replace = false) {
    if (!result.source.parts.length) throw invalidSource();
    previousId = "";
    capture = result;
    if (replace || !url.value) url.value = result.source.url;
    if (replace || !heading.value) heading.value = result.source.title || fallback;
    content.value = result.source.parts.map((p) => p.text).join("\n\n");
    citation.value = String(Math.max(0, result.source.parts.findIndex((p) => !/^h[1-3]$/.test(p.type))) + 1);
    refreshSelection();
  }
  function invalidSource() {
    return Error(L("\u672A\u8BC6\u522B\u5230\u6B63\u6587\uFF0C\u8BF7\u7C98\u8D34\u6587\u5B57\u6216\u9009\u62E9\u5B8C\u6574\u7684\u6587\u7AE0\u3002", "No article text found. Paste text or select a complete article."));
  }
  content.oninput = () => {
    capture = void 0;
    previousId = "";
    refreshSelection();
  };
  url.oninput = () => {
    previousId = "";
  };
  function selectByCaret() {
    if (!content.value.trim()) return;
    const before = content.value.slice(0, content.selectionStart);
    if (capture) {
      let pos = 0;
      for (const [i, p] of capture.source.parts.entries()) {
        pos += p.text.length;
        if (before.length <= pos) {
          citation.value = String(i + 1);
          break;
        }
        pos += 2;
      }
    } else citation.value = String(content.value.slice(0, content.selectionStart + 1).split(/\r?\n/).filter((v) => v.trim()).length || 1);
    refreshSelection();
  }
  content.onclick = content.onselect = selectByCaret;
  citation.oninput = refreshSelection;
  content.onpaste = (e) => {
    if (content.value && !(content.selectionStart === 0 && content.selectionEnd === content.value.length)) return;
    const markup = e.clipboardData?.getData("text/html");
    if (!markup) return;
    try {
      const result = captureArticle(markup, "html");
      if (!result.source.parts.length) return;
      e.preventDefault();
      showCapture(result);
    } catch (e2) {
      message(e2 instanceof Error ? e2.message : invalidSource().message, true);
    }
  };
  async function versions() {
    const visible = (p) => /^sv1[a-f0-9]{32}/.test(p.id) && p.locked && !trashed(S.doc, p) && hasPageAccess(p) && (!S.team || S.team.info.owners[p.id]);
    const pending = Object.values(S.doc.pages).filter((p) => visible(p) && S.team?.bodyPending?.(p.id) && !S.team.independentBodyPending?.(p.id)).map((p) => p.id);
    if (pending.length) await completePages(check, pending);
    const current = S.pageId || "";
    const family = current.match(/^s[nv]1([a-f0-9]{32})/)?.[1];
    const related = (id) => Number(!!family && id.startsWith("sv1" + family));
    const list = Object.values(S.doc.pages).filter((p) => visible(p) && p.blocks[0]?.type === "bookmark" && p.blocks[1]?.emoji === "\u{1F553}").sort((a, b) => related(b.id) - related(a.id) || b.created - a.created);
    if (!list.length) throw Error(L("\u8FD8\u6CA1\u6709\u53EF\u5F15\u7528\u7684\u7F51\u9875\u539F\u6587\u3002", "No web clips available yet."));
    const excerpt = div("source-import-passage");
    const show = (id) => {
      excerpt.textContent = list.find((p) => p.id === id)?.blocks[0]?.url || "";
    };
    const initial = list.find((p) => p.id === current)?.id || list[0].id;
    const picker = select(list.map((p) => [p.id, p.title]), initial, show);
    show(initial);
    body.replaceChildren(
      field(L("\u539F\u6587\u7248\u672C", "Source version"), picker),
      excerpt,
      note(L("\u9009\u597D\u7248\u672C\u540E\uFF0C\u70B9\u51FB\u6B63\u6587\u4E2D\u7684\u6BB5\u843D\u5373\u53EF\u5F15\u7528\u3002", "Choose a version, then click a passage to cite it."))
    );
    footer.replaceChildren(
      status,
      grow(),
      btn(null, L("\u8FD4\u56DE", "Back"), form, "btn border"),
      btn(null, L("\u9009\u62E9\u7248\u672C", "Use version"), () => task(async () => {
        const p = S.doc?.pages[picker.value];
        if (!p || !hasPageAccess(p)) throw sourceConflict();
        const article = previousArticle(p);
        const key = await sourceKey(sourcePath(), article.source);
        await readSources([key], check);
        if (sourceRole(p.id, key) !== "version" || !sourcePages(key).includes(p)) throw sourceConflict();
        showCapture(article, "", true);
        previousId = p.id;
        form();
      }), "btn primary")
    );
  }
  function form() {
    const load = (accept) => task(async () => {
      const [file2] = await pickFiles(accept);
      check();
      if (file2) await readFile(file2);
    });
    edit.replaceChildren(
      div(
        "source-import-files",
        btn("upload", L("\u6253\u5F00\u6587\u7AE0\u6587\u4EF6", "Open article"), () => load(".htm,.html,.md,.markdown,.txt"), "btn border"),
        btn("book", L("\u5BFC\u5165\u4E66\u6458", "Import highlights"), () => load(".json,.csv,.tsv"), "btn border"),
        Object.keys(S.doc?.pages || {}).some((id) => /^sv1[a-f0-9]{32}/.test(id)) ? btn("history", L("\u5F15\u7528\u65E7\u7248", "Cite a version"), () => task(versions), "btn border") : null
      ),
      note(L("\u6587\u7AE0\u652F\u6301 HTML\u3001Markdown \u548C TXT\u3002\u4E66\u6458\u652F\u6301 Readwise JSON\u3001CSV \u548C TSV\u3002", "Open HTML, Markdown or TXT articles, or Readwise JSON, CSV and TSV highlights.")),
      field(L("\u539F\u59CB\u7F51\u5740", "Source URL"), url),
      field(L("\u6807\u9898", "Title"), heading),
      field(L("\u6B63\u6587", "Article text"), content),
      example,
      h("label", "source-import-copy", copy, L("\u540C\u65F6\u6458\u5F55\u8FD9\u4E00\u6BB5\u5230\u6279\u6CE8\u9875", "Copy this paragraph to the notes page")),
      field(L("\u4E2A\u4EBA\u6279\u6CE8", "Personal note"), comment)
    );
    body.replaceChildren(edit);
    refreshSelection();
    footer.replaceChildren(
      status,
      grow(),
      btn(null, L("\u53D6\u6D88", "Cancel"), closeModal, "btn border"),
      btn(null, L("\u9884\u89C8\u526A\u85CF", "Preview clip"), () => task(async () => {
        const original = sourceURL(url.value);
        if (!content.value.trim()) throw invalidSource();
        const doc = capture || captureArticle(content.value, "text");
        const source = { ...doc.source, url: original, title: heading.value.trim() || new URL(original).hostname };
        const index = Number(citation.value) - 1;
        if (!Number.isInteger(index) || !source.parts[index]) throw Error(L("\u8BF7\u68C0\u67E5\u6BB5\u843D\u7F16\u53F7\u3002", "Check the paragraph number."));
        await preview({ sources: [source], warnings: doc.warnings }, { index, note: comment.value, copy: copy.checked });
      }), "btn primary")
    );
    body.scrollTop = 0;
  }
  async function readFile(input2) {
    check();
    const raw = await readUtf8Text(input2, input2.name, sourceByteLimit);
    check();
    const ext = input2.name.split(".").pop()?.toLowerCase();
    if (ext === "json" || ext === "csv" || ext === "tsv") return preview(readHighlights(raw, ext));
    if (!ext || !["htm", "html", "md", "markdown", "txt"].includes(ext)) throw invalidSource();
    const format = ext === "html" || ext === "htm" ? "html" : ext === "txt" ? "text" : "markdown";
    showCapture(captureArticle(raw, format), input2.name.replace(/\.[^.]+$/, ""), true);
  }
  async function preview(reading, reference) {
    const list = [];
    const path = sourcePath();
    const keys = await Promise.all(reading.sources.map((source) => sourceKey(path, source)));
    await readSources(keys, check);
    for (const [i, source] of reading.sources.entries()) list.push(await previewSource(source, keys[i], check, reference));
    check();
    if (reference && previousId && list[0].plan.opening.page !== previousId) throw sourceConflict();
    const writes = list.filter((row) => row.plan.citations || row.plan.snapshot).length;
    const items = list.map((row) => {
      const { source, plan } = row;
      const card = div(
        "source-import-card",
        h("strong", "", plan.snapshot?.title || plan.notebook.title),
        div("source-import-summary", summary(row)),
        note([source.author, source.url || source.identifier].filter(Boolean).join(" \xB7 "))
      );
      const part = source.parts[reference?.index || 0];
      card.append(div("source-import-passage", part.text.slice(0, 750)));
      if (reference?.note || part.note) card.append(note(L("\u6279\u6CE8", "Note") + " \xB7 " + (reference?.note || part.note || "").slice(0, 500)));
      if (!plan.snapshot) card.append(btn("link", L("\u6253\u5F00\u539F\u6587\u6BB5\u843D", "Open cited paragraph"), () => {
        try {
          check();
          openPage(plan.opening.page, plan.opening.block);
        } catch (e) {
          message(sourceConflict().message, true);
        }
      }, "btn subtle"));
      return card;
    });
    body.replaceChildren(
      h("strong", "", L("\u786E\u8BA4\u5BFC\u5165", "Review import")),
      note(L("\u539F\u6587\u5355\u72EC\u4FDD\u5B58\u4E3A\u9501\u5B9A\u9875\u9762\u3002\u66F4\u65B0\u4F1A\u4FDD\u7559\u65E7\u7248\u548C\u5DF2\u6709\u6279\u6CE8\u3002", "Sources are saved on separate locked pages. Updates keep earlier versions and notes.")),
      ...items,
      ...reading.warnings.map((t) => note(t)),
      note(reference ? reference.copy ? L("\u6279\u6CE8\u9875\u5C06\u5305\u542B\u6240\u9009\u6BB5\u843D\u7684\u6587\u5B57\u3002", "The notes page will include the selected text.") : L("\u6279\u6CE8\u9875\u53EA\u4FDD\u7559\u6BB5\u843D\u94FE\u63A5\u4E0E\u4E2A\u4EBA\u6279\u6CE8\u3002", "Your notes will include a passage link and personal annotation.") : L("\u6BCF\u4E2A\u6765\u6E90\u5355\u72EC\u4FDD\u5B58\uFF0C\u6279\u6CE8\u9875\u5C06\u5305\u542B\u6458\u5F55\u6587\u5B57\u3002\u4E2D\u65AD\u540E\u9009\u62E9\u540C\u4E00\u6587\u4EF6\u53EF\u7EE7\u7EED\u3002", "Each source is saved separately. Notes include highlight text. Reselect this file to resume."))
    );
    body.scrollTop = 0;
    footer.replaceChildren(
      status,
      grow(),
      btn(null, L("\u8FD4\u56DE", "Back"), () => {
        message("");
        form();
      }, "btn border"),
      btn(null, writes ? L("\u786E\u8BA4\u5BFC\u5165", "Import") : L("\u6253\u5F00\u6279\u6CE8", "Open notes"), () => task(async () => {
        if (!S.doc?.home) await completePages(check);
        await flush();
        check();
        if (S.team && !await S.team.connected()) throw notReady();
        check();
        let done = 0;
        for (const row of list) {
          message(L("\u6B63\u5728\u4FDD\u5B58 ", "Saving ") + (done + 1) + " / " + list.length);
          await commitSource(row, check);
          check();
          done++;
          if (done < list.length) await new Promise((resolve) => setTimeout(resolve, 0));
        }
        check();
        openPage((list.find((row) => row.plan.citations) || list[0]).plan.notebook.id);
        if (writes) toast(L("\u5DF2\u4FDD\u5B58 " + writes + " \u4E2A\u6765\u6E90", "Saved " + writes + " sources"));
      }), "btn primary")
    );
  }
  form();
  if (file) void task(() => readFile(file));
}
export {openSourceImport}
