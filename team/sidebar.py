"""Account-specific navigation. Pins refer only to pages the caller can see."""

import copy

from .core import Problem, dump, ident, load, need, now, text


SHORTCUTS = {"add", "database", "chat", "history", "meeting", "agent", "library", "home", "remind", "favorites", "templates"}
SECTIONS = {"recent", "favorite", "shared", "private", "spaces", "chats", "agents", "upcoming", "meetings"}
UNLIMITED_SECTIONS = {"private", "shared", "favorite", "spaces"}


def upcoming(scope):
    if scope.u.public:
        return []
    rows = scope.db.execute(
        """SELECT id, pid, due, msg FROM inbox
           WHERE user=? AND kind='reminder' AND archived=0 AND due>? ORDER BY due LIMIT 100""",
        (scope.u.id, now()),
    )
    return [dict(row) for row in rows if scope.role(row["pid"]) and not scope.hidden(row["pid"])]


def visible_layout(scope, layout):
    if not layout:
        return None
    layout = copy.deepcopy(layout)

    def visible(key):
        if not key.startswith(("page:", "view:")):
            return True
        pid = key.split(":")[1]
        return scope.role(pid) and not scope.hidden(pid)

    if "collections" in layout:
        layout["collections"] = [
            rule for rule in layout["collections"]
            if not rule.get("parent") or visible("page:" + rule["parent"])
        ]
    for tab in layout["tabs"]:
        for group in ("shortcuts", "sections"):
            tab[group] = [key for key in tab[group] if visible(key)]
        tab["options"] = {k: v for k, v in tab["options"].items() if k in tab["sections"]}
    return layout


def _collections(scope, rules):
    bad = "动态集合设置无效"
    need(isinstance(rules, list) and len(rules) <= 32, bad, 422)
    ids = set()
    clean = []
    for row in rules:
        need(isinstance(row, dict) and ident(row.get("id")) and row["id"] not in ids, bad, 422)
        ids.add(row["id"])
        name, term, mode = row.get("name"), row.get("term"), row.get("scope")
        days, parent, files = row.get("days"), row.get("parent"), row.get("files")
        need(isinstance(name, str) and name.strip() and len(name) <= 48
             and isinstance(term, str) and len(term) <= 128
             and type(days) is int and days in (0, 1, 7, 14, 30, 90)
             and mode in ("all", "root", "nested", "record", "tree")
             and files in ("any", "with", "without") and type(row.get("favorite")) is bool
             and (ident(parent) if mode == "tree" else parent == ""), bad, 422)
        if mode == "tree":
            need(scope.role(parent) and not scope.hidden(parent))
        clean.append(dict(id=row["id"], name=name.strip(), term=term.strip(), days=days,
                          scope=mode, parent=parent, files=files, favorite=row["favorite"]))
    return clean


def _restore_hidden(scope, old, tabs, rules):
    # The client can only edit its projection. Keep inaccessible pins private,
    # keyed by the original tab. Explicitly deleting a tab also deletes its pins.
    def hidden(pid):
        return pid in scope.pages and (not scope.role(pid) or scope.hidden(pid))

    by_id = {row["id"]: row for row in old.get("tabs", [])}
    for tab in tabs:
        previous = by_id.get(tab["id"], {})
        for group in ("sections", "shortcuts"):
            for index, key in enumerate(previous.get(group, [])):
                if key.startswith(("view:", "page:")) and hidden(key.split(":")[1]):
                    tab[group].insert(index, key)
                    if key in previous.get("options", {}):
                        tab["options"][key] = previous["options"][key]
    if rules is not None:
        ids = {r["id"] for r in rules}
        for index, rule in enumerate(old.get("collections", [])):
            if rule["id"] not in ids and hidden(rule.get("parent")):
                rules.insert(index, rule)


def save_layout(scope, msg):
    db, user = scope.db, scope.u
    need(not user.public)
    tabs = msg.get("tabs")
    need(isinstance(tabs, list) and 1 <= len(tabs) <= 6 and len(dump(tabs)) <= 32768, "侧边栏设置无效", 422)
    ids = set()
    clean = []
    for tab in tabs:
        need(isinstance(tab, dict) and ident(tab.get("id")) and tab["id"] not in ids, "选项卡无效", 422)
        ids.add(tab["id"])
        name = text(tab.get("name"), 32).strip()
        entry = {"id": tab["id"], "name": name, "options": {}}
        for group, allowed, prefix, size in (
            ("shortcuts", SHORTCUTS, "page", 2), ("sections", SECTIONS, "view", 4)
        ):
            keys = tab.get(group)
            need(isinstance(keys, list) and len(keys) <= 25, "侧边栏项目过多", 422)
            entry[group] = []
            for key in keys:
                need(isinstance(key, str) and key not in entry[group], "侧边栏项目无效", 422)
                if key not in allowed:
                    parts = key.split(":")
                    need(len(parts) == size and parts[0] == prefix and all(map(ident, parts[1:])), "快捷方式无效", 422)
                    need(scope.role(parts[1]) and not scope.hidden(parts[1]))
                entry[group].append(key)
        need(sum(k.startswith("view:") for k in entry["sections"]) <= 3, "每个选项卡最多固定三个视图", 422)
        options = tab.get("options", {})
        need(isinstance(options, dict), "版块设置无效", 422)
        for key, value in options.items():
            need(key in entry["sections"] and isinstance(value, dict), "版块设置无效", 422)
            limit = value.get("limit", 0 if key in UNLIMITED_SECTIONS else 10)
            order = value.get("sort", "default")
            source = value.get("source", "all")
            need(type(limit) is int and limit in (0, 5, 10, 15, 20), "显示数量无效", 422)
            need(order in ("default", "edited", "title") and source in ("all", "mine", "others"), "排序或来源无效", 422)
            entry["options"][key] = dict(limit=limit, sort=order, source=source)
        clean.append(entry)
    prefs = load(db.execute("SELECT prefs FROM users WHERE id=?", (user.id,)).fetchone()[0])
    version = prefs.get("sidebar", {}).get("version", 0)
    if msg.get("version") != version:
        # Return only this account's currently visible layout. Incremental
        # sync does not carry sidebar changes made in another window.
        raise Problem("侧边栏已在其他窗口更新，请核对后重试", 409,
                      sidebar=visible_layout(scope, prefs.get("sidebar")), access=scope.access)
    rules = _collections(scope, msg["collections"]) if "collections" in msg else prefs.get("sidebar", {}).get("collections")
    _restore_hidden(scope, prefs.get("sidebar", {}), clean, rules if "collections" in msg else None)
    for entry in clean:
        need(len(entry["shortcuts"]) <= 25 and len(entry["sections"]) <= 25, "含暂时隐藏的项目，每组最多 25 项", 422)
        need(sum(k.startswith("view:") for k in entry["sections"]) <= 3,
             "含暂时隐藏的视图，每个选项卡最多固定三个视图", 422)
    need(not rules or len(rules) <= 32, "含暂时隐藏的集合，最多 32 个动态集合", 422)
    prefs["sidebar"] = dict(tabs=clean, version=version + 1)
    if rules is not None:
        prefs["sidebar"]["collections"] = rules
    db.execute("UPDATE users SET prefs=? WHERE id=?", (dump(prefs), user.id))
    return visible_layout(scope, prefs["sidebar"])
