// Auto-generated from web/collections.ts by ops/web-build.ts. Do not edit directly.
import {S, hasPageAccess, title, viewOwner} from './state.js'
import {uid, pages, trashed} from './model.js'
import {L, div, btn, ib, field, input, select, grow, toggle, confirmAction, toast, modal, modalHead, closeModal, fail, pref, preferences} from './ui.js'
import {collectionFilter} from './collection-rules.js'
import {isCollectionList} from './collection-schema.js'
function visibleParent(id) {
  const doc = S.doc, p = doc && Object.hasOwn(doc.pages, id) && doc.pages[id];
  return p && !p.template && !trashed(doc, p) && hasPageAccess(p) ? p : null;
}
function savedRules() {
  const list = S.team ? S.team.info.sidebar?.collections : pref.collections;
  return isCollectionList(list) ? list : [];
}
function currentCollection(r) {
  return !!S.doc && (!r.parent || !!visibleParent(r.parent)) && savedRules().some((item) => Object.keys(r).every((key) => r[key] === item[key]));
}
function watchCollection(refresh) {
  let day = 0, timer = 0, stopped = false;
  const schedule = () => {
    if (stopped) return;
    clearTimeout(day);
    const next = /* @__PURE__ */ new Date();
    next.setHours(24, 0, 0, 0);
    day = window.setTimeout(() => {
      refresh();
      schedule();
    }, Math.max(1, next.getTime() - Date.now()));
  };
  const update = () => {
    clearTimeout(timer);
    timer = window.setTimeout(refresh, 100);
  };
  const visible = () => {
    if (!document.hidden) {
      schedule();
      refresh();
    }
  };
  const listeners = ["ink:pages-changed", "ink:pages-ready"];
  schedule();
  for (const name of listeners) document.addEventListener(name, refresh);
  document.addEventListener("visibilitychange", visible);
  document.addEventListener("ink:status", update);
  return () => {
    stopped = true;
    clearTimeout(day);
    clearTimeout(timer);
    for (const name of listeners) document.removeEventListener(name, refresh);
    document.removeEventListener("visibilitychange", visible);
    document.removeEventListener("ink:status", update);
  };
}
function collectionSection(actions) {
  const create = L("\u65B0\u5EFA\u52A8\u6001\u96C6\u5408", "New smart collection");
  const heading = L("\u52A8\u6001\u96C6\u5408", "Smart collections");
  function edit(original) {
    const rules2 = savedRules(), base = Number(S.team?.info.sidebar?.version) || 0;
    const owns = viewOwner();
    if (!owns() || !S.doc || S.team?.public || original && !currentCollection(original)) return;
    if (!original && rules2.length >= 32) return toast(L("\u6700\u591A\u53EF\u4FDD\u5B58 32 \u4E2A\u52A8\u6001\u96C6\u5408", "You can save up to 32 collections"));
    const draft = original ? { ...original } : { id: uid(), name: "", term: "", days: 0, scope: "all", files: "any", parent: "", favorite: false };
    const label = original ? L("\u7F16\u8F91\u52A8\u6001\u96C6\u5408", "Edit smart collection") : create;
    const name = input(draft.name, L("\u96C6\u5408\u540D\u79F0", "Collection name"), null, { maxLength: 48 });
    const term = input(draft.term, L("\u6807\u9898\u542B\u6709\u7684\u6587\u5B57\uFF0C\u53EF\u7559\u7A7A", "Optional title keywords"), update, { maxLength: 128 });
    const parent = btn(null, "", () => actions.pick((p) => {
      if (p && owns()) {
        draft.parent = p.id;
        update();
      }
    }), "input collection-parent");
    const source = field(L("\u9009\u62E9\u4E0A\u7EA7\u9875\u9762", "Parent page"), parent);
    const scope = select([["all", L("\u5168\u90E8\u9875\u9762", "All pages")], ["root", L("\u9876\u5C42\u9875\u9762", "Top-level pages")], ["nested", L("\u6240\u6709\u5B50\u9875\u9762", "All subpages")], ["record", L("\u6570\u636E\u5E93\u6761\u76EE", "Database entries")], ["tree", L("\u6307\u5B9A\u9875\u9762\u4E0B\u7684\u5185\u5BB9", "Under a page")]], draft.scope, update);
    const days = select([["0", L("\u4E0D\u9650\u65F6\u95F4", "Any time")], ["1", L("\u4ECA\u5929", "Today")], ...[7, 14, 30, 90].map((n) => [String(n), L("\u6700\u8FD1 " + n + " \u5929", "Last " + n + " days")])], String(draft.days), update);
    const files = select([["any", L("\u4E0D\u9650\u9644\u4EF6", "Any")], ["with", L("\u6709\u9644\u4EF6", "With attachments")], ["without", L("\u65E0\u9644\u4EF6", "No attachments")]], draft.files, update);
    const favorite = toggle(L("\u4EC5\u663E\u793A\u6536\u85CF", "Favorites only"), draft.favorite, (value) => {
      draft.favorite = value;
      update();
    }, "star");
    const count = div("meta collection-count");
    count.setAttribute("aria-live", "polite");
    const save = btn(null, L("\u4FDD\u5B58", "Save"), () => submit(false), "btn primary");
    const remove = original ? btn(null, L("\u5220\u9664", "Delete"), () => confirmAction(
      L("\u5220\u9664\u8FD9\u4E2A\u96C6\u5408\uFF1F", "Delete this collection?"),
      L("\u96C6\u5408\u91CC\u7684\u9875\u9762\u5C06\u5168\u90E8\u4FDD\u7559\u3002", "All pages will be kept."),
      () => submit(true),
      L("\u5220\u9664", "Delete"),
      true
    ), "btn danger") : null;
    let busy = false, pending = 0, closed = false;
    function read() {
      draft.name = name.value.trim();
      draft.term = term.value.trim();
      draft.scope = scope.value;
      draft.days = Number(days.value);
      draft.files = files.value;
    }
    function valid() {
      return !closed && owns() && !!S.doc && !S.team?.public;
    }
    function editable() {
      return valid() && (Number(S.team?.info.sidebar?.version) || 0) === base && (!original || currentCollection(original));
    }
    function update() {
      clearTimeout(pending);
      if (!editable()) {
        count.textContent = L("\u96C6\u5408\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00", "Collection changed. Reopen to edit.");
        parent.textContent = "";
        save.disabled = body.inert = true;
        if (remove) remove.disabled = true;
        return;
      }
      body.inert = busy;
      if (remove) remove.disabled = busy;
      read();
      source.hidden = draft.scope !== "tree";
      const p = visibleParent(draft.parent);
      parent.textContent = p ? title(p) : L("\u9009\u62E9\u9875\u9762\u2026", "Choose a page\u2026");
      parent.setAttribute("aria-label", L("\u9009\u62E9\u4E0A\u7EA7\u9875\u9762", "Choose a parent page"));
      const invalid = !source.hidden && !p;
      save.disabled = busy || invalid;
      if (invalid) {
        count.textContent = "";
        return;
      }
      pending = window.setTimeout(() => {
        if (!editable() || !S.doc) return;
        const matches = collectionFilter(S.doc, draft);
        const n = pages(S.doc).filter((p2) => hasPageAccess(p2) && matches(p2)).length;
        count.textContent = L(n + " \u4E2A\u9875\u9762", n + " matching pages");
      }, 120);
    }
    async function submit(deleting) {
      if (busy || !valid()) return;
      if (!editable()) return update();
      const rules3 = savedRules();
      read();
      if (!deleting) {
        if (!draft.name) {
          name.focus();
          return toast(L("\u8BF7\u586B\u5199\u96C6\u5408\u540D\u79F0", "Enter a collection name"));
        }
        if (draft.scope !== "tree") draft.parent = "";
        if (draft.parent && !visibleParent(draft.parent) || draft.scope === "tree" && !draft.parent) return update();
      }
      const next = deleting ? rules3.filter((r) => r.id !== draft.id) : original ? rules3.map((r) => r.id === draft.id ? { ...draft } : r) : [...rules3, { ...draft }];
      if (!isCollectionList(next)) return toast(L("\u8BF7\u68C0\u67E5\u96C6\u5408\u8BBE\u7F6E", "Check the collection settings"));
      busy = save.disabled = true;
      if (remove) remove.disabled = true;
      body.inert = true;
      try {
        if (S.team) {
          if (!S.team.saveCollections || !await S.team.saveCollections(next, base)) {
            if (valid()) toast(L("\u8BBF\u95EE\u8303\u56F4\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u96C6\u5408", "Access changed. Review the collection."));
            return;
          }
        } else {
          pref.collections = next;
          preferences();
        }
        if (!valid()) return;
        closeModal();
        if (!S.team) actions.redraw();
        if (!deleting) actions.open({ ...draft });
      } catch (e) {
        if (valid()) fail(e);
      } finally {
        busy = body.inert = false;
        if (remove) remove.disabled = false;
        if (valid()) update();
      }
    }
    const body = div(
      "modal-body",
      field(L("\u540D\u79F0", "Name"), name),
      field(L("\u9875\u9762\u8303\u56F4", "Scope"), scope),
      source,
      field(L("\u6807\u9898\u5305\u542B", "Title contains"), term),
      div("collection-grid", field(L("\u6700\u540E\u7F16\u8F91", "Last edited"), days), field(L("\u9644\u4EF6", "Attachments"), files)),
      favorite
    );
    const unwatch = watchCollection(update);
    modal(
      [modalHead(label), body, div("modal-foot", remove, grow(), count, save)],
      { title: label, width: 444, focus: name, cls: "collection-edit", strict: true, close: () => {
        closed = true;
        clearTimeout(pending);
        unwatch();
      } }
    );
    update();
  }
  const rules = savedRules().filter((r) => !r.parent || visibleParent(r.parent));
  if (!rules.length) return btn("filter", heading, () => edit(), "nav-btn collection-new", create, 18);
  const rows = rules.map((rule) => div(
    "collection-row",
    btn("filter", rule.name, () => {
      if (currentCollection(rule)) actions.open(rule);
    }, "nav-btn", rule.name, 17),
    ib("more", L("\u7F16\u8F91\u96C6\u5408\u300C" + rule.name + "\u300D", "Edit " + rule.name), () => edit(rule), "tiny", 16)
  ));
  return actions.section("collections", heading, rows, [ib("plus", create, () => edit(), "tiny", 16)]);
}
export {collectionSection, currentCollection, watchCollection}
