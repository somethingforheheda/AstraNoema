"""Transactional per-record saves with access projections and versioned rich text."""

from __future__ import annotations

import copy
import re
import zlib
from datetime import datetime

from notebook_api import make_page, referenced_nodes, text_of

from .access import revoke_links
from .anchors import update_anchors
from .core import (
    CONTENT,
    EDIT,
    FULL,
    Problem,
    access_changed,
    current,
    digest,
    dump,
    event,
    ident,
    load,
    meta,
    need,
    now,
    registry_access_floor,
    workspace_display_name,
    text,
)
from .inline_refs import project_refs, restore_refs
from .rich import merge, same_json
from .schema import cell, validate, validate_db, validate_page
from .sidebar import visible_layout

FIELDS = ("pages", "dbs")
READ_ONLY_COL_TYPES = frozenset({"formula", "rollup", "created", "updated", "id"})
ISO_SCHEMA_DATE = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}(?:[T ][0-9]{2}:[0-9]{2}"
    r"(?::[0-9]{2}(?:\.[0-9]+)?)?(?:Z|[+-](?:[01][0-9]|2[0-3]):?[0-5][0-9])?)?"
)
SCHEMA_VALUE_CONFLICT = "该属性仍有受保护或未同步的记录值，无法直接删除或更改"
SCHEMA_RESIDUE_CONFLICT = "该属性标识存在未清理的历史记录值，请使用新属性"


def _empty_prop(value):
    """Recognize stored blank sentinels without treating numeric zero as false."""
    return (
        value is None or value == "" or value is False or value == []
        or isinstance(value, dict) and not value.keys() - {"start", "end"}
        and value.get("start") == "" and value.get("end", "") == ""
    )


def _blank_for_other_type(typ, value):
    # A protected row keeps its original bytes when a blank column changes type.
    if value is False:
        return typ != "check"
    if isinstance(value, list) and not value:
        return typ not in ("multi", "person", "relation", "file")
    if isinstance(value, dict) and _empty_prop(value):
        return typ != "date"
    return value == "" and typ in ("multi", "check", "person", "relation", "file")


def _schema_date(value):
    if not isinstance(value, str) or not ISO_SCHEMA_DATE.fullmatch(value):
        return False
    try:
        datetime.fromisoformat(value.replace("Z", "+00:00"))
        return True
    except ValueError:
        return False


def _validate_conversion(s, col, value, changed, page_db, created):
    """Recheck even unchanged JSON when the schema changes its interpretation."""
    typ = col["type"]
    if typ in READ_ONLY_COL_TYPES:
        need(value is None or value == "", SCHEMA_VALUE_CONFLICT, 409)
        return
    try:
        cell(col, value)
    except Problem:
        if changed:
            raise
        need(False, SCHEMA_VALUE_CONFLICT, 409)
    if _empty_prop(value):
        return
    valid = True
    if typ == "date":
        if isinstance(value, dict):
            start, end = value["start"], value.get("end")
            valid = _schema_date(start) and (not end or (_schema_date(end) and start <= end))
        else:
            valid = _schema_date(value)
    elif typ == "relation":
        target = col.get("target")
        valid = target and all(
            ident(i) and (s.role(i) or i in created) and page_db(i) == target for i in value
        )
    elif typ == "person":
        valid = all(
            ident(i) and s.db.execute(
                "SELECT 1 FROM users WHERE id=? AND disabled=0 AND kind!='anonymous'", (i,)
            ).fetchone()
            for i in value
        )
    need(valid, SCHEMA_VALUE_CONFLICT, 422 if changed else 409)


def relation_layouts(s, dbs):
    """Only the transaction's proposed column types can permit a non-list edit.
    Schema and role checks still run on the final, merged database definition.
    """
    return {
        did: {
            col["id"]: col.get("target") for col in db["columns"]
            if isinstance(col, dict) and col.get("type") == "relation" and ident(col.get("id"))
        }
        for did, db in dbs.items()
        if isinstance(db, dict) and isinstance(db.get("columns"), list)
        and did in s.dbs and not s.u.public and s.db_role(did) >= EDIT
    }


def _purged_target(s, did, pid):
    # A hidden or trashed page still exists. Only a confirmed permanent
    # deletion can release the obsolete link during an owner's schema edit.
    return pid not in s.pages and s.db_role(did) == FULL and s.db.execute(
        "SELECT 1 FROM versions WHERE kind='pages' AND id=? AND data IS NULL", (pid,)
    ).fetchone() is not None


def _previous_columns(db, did):
    # Read once on the uncommon path where a converted blank survived column
    # deletion on a protected row. Never use history to restore a nonblank value.
    row = db.execute(
        "SELECT rev FROM versions WHERE kind='dbs' AND id=? ORDER BY rev DESC LIMIT 1 OFFSET 1",
        (did,),
    ).fetchone()
    if not row:
        return {}
    return {c["id"]: c for c in historical(db, "dbs", did, row[0])["columns"]}


def _check_column_changes(s, db, did, old, d, pages, created, page_db):
    previous = {c["id"]: c for c in old["columns"]}
    current = {c["id"]: c for c in d["columns"]}
    removed = previous.keys() - current.keys()
    added = current.keys() - previous.keys()
    conversions, narrowed = [], {}
    for cid in current.keys() & previous.keys():
        before, after = previous[cid], current[cid]
        typ = after["type"]
        if before["type"] != typ or typ == "relation" and before.get("target") != after.get("target"):
            conversions.append(cid)
        elif typ in ("select", "status", "multi") and before["options"] != after["options"]:
            dropped = {o["name"] for o in before["options"]} - {o["name"] for o in after["options"]}
            if dropped:
                narrowed[cid] = dropped
    if not (removed or added or conversions or narrowed):
        return

    prior_columns = None

    def check_row(row_id, before, after):
        nonlocal prior_columns
        old_props, props = before.get("props", {}), after["props"]
        for cid in removed:
            need(_empty_prop(props.get(cid)), SCHEMA_VALUE_CONFLICT, 409)
        for cid in added:
            # Reusing an ID must not reveal old values on restore or on an unrelated update.
            old_val = old_props.get(cid)
            if old_val is None:
                continue
            col = current[cid]
            need(_empty_prop(old_val), SCHEMA_RESIDUE_CONFLICT, 409)
            if _blank_for_other_type(col["type"], old_val):
                if prior_columns is None:
                    prior_columns = _previous_columns(db, did)
                need(prior_columns.get(cid) == col, SCHEMA_RESIDUE_CONFLICT, 409)
                continue
            if same_json(props.get(cid), old_val):
                _validate_conversion(s, col, old_val, False, page_db, created)
        for cid in conversions:
            old_val, value = old_props.get(cid), props.get(cid)
            if old_val is None and value is None:
                continue
            typ = previous[cid]["type"]
            changed = not same_json(value, old_val)
            if not changed and _empty_prop(old_val):
                continue
            if not _empty_prop(old_val):
                writable = s.can_write(row_id) and s.column(did, cid) >= CONTENT
                locked = before.get("locked") and s.role(row_id) < FULL
                need(writable and not locked, SCHEMA_VALUE_CONFLICT, 409)
                if typ == "relation":
                    need(
                        isinstance(old_val, list) and all(s.role(i) or _purged_target(s, did, i) for i in old_val),
                        SCHEMA_VALUE_CONFLICT, 409,
                    )
                if typ in ("person", "relation") and current[cid]["type"] != typ:
                    need(changed, SCHEMA_VALUE_CONFLICT, 409)
            _validate_conversion(s, current[cid], value, changed, page_db, created)
        for cid, dropped in narrowed.items():
            val = props.get(cid)
            values = val if isinstance(val, list) else [val]
            need(not any(isinstance(v, str) and v in dropped for v in values), SCHEMA_VALUE_CONFLICT, 409)

    # Query the source records, including trash, in the saving transaction. Linked
    # views owned by other people cannot veto a change to this database.
    for row_id, raw_row in db.execute("SELECT id,data FROM pages WHERE dbid=?", (did,)):
        if row_id in pages and pages[row_id] is None:
            continue
        before = load(raw_row)
        check_row(row_id, before, pages.get(row_id, before))
    for row_id in created:
        row = pages.get(row_id)
        if row and row.get("db") == did:
            check_row(row_id, {}, row)


def assets(obj):
    if isinstance(obj, dict):
        if isinstance(obj.get("asset"), str):
            yield obj["asset"]
        for v in obj.values():
            yield from assets(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from assets(v)


def raw(db, kind, key):
    assert kind in FIELDS
    row = db.execute("SELECT data FROM " + kind + " WHERE id=?", (key,)).fetchone()
    need(row)
    return load(row[0])


def historical(db, kind, key, rev):
    row = db.execute(
        "SELECT data FROM versions WHERE kind=? AND id=? AND rev=?", (kind, key, rev)
    ).fetchone()
    need(row and row[0], "历史版本不可用，请重新加载", 409)
    return load(zlib.decompress(row[0]))


def columns(scope, did):
    if not hasattr(scope, "cols"):
        scope.cols = {}
    if did not in scope.cols:
        data = raw(scope.db, "dbs", did)
        scope.cols[did] = {c["id"]: c for c in data["columns"]}
    return scope.cols[did]


def project_db(s, d):
    did = d["id"]
    need(s.db_role(did))
    if s.db_role(did) < FULL:
        d.pop("removed", None)
    d["columns"] = [c for c in d["columns"] if s.column(did, c["id"])]
    for k in ("order", "templates"):
        d[k] = [pid for pid in d[k] if s.role(pid)]
    if d.get("default") and not s.role(d["default"]):
        d.pop("default", None)
    for c in d["columns"]:
        if c.get("target") and not s.db_role(c["target"]):
            c.pop("target", None)
            c.pop("mirror", None)
        if c.get("type") == "person" and s.u.public:
            c.pop("options", None)
            c["options"] = []
    return d


def visible_block(s, b):
    if b["type"] == "database":
        return bool(s.db_role(b["db"]))
    if b["type"] in ("page", "link"):
        return bool(s.role(b["page"]))
    return True


def safe_view(v, blocked):
    def allowed(seq):
        return [
            {**f, "filters": allowed(f["filters"])} if "filters" in f else f
            for f in seq
            if f.get("col") not in blocked
        ]

    for k in ["filters", "sorts", "colors"]:
        if k in v:
            v[k] = allowed(v[k])
    for k in ["widths", "wrap", "calc"]:
        if k in v:
            v[k] = {i: j for i, j in v[k].items() if i not in blocked}
    for k in ["hidden", "columnOrder"]:
        if k in v:
            v[k] = [i for i in v[k] if i not in blocked]
    for k in ["group", "subGroup", "date", "freeze", "preview", "chartValue"]:
        if isinstance(v.get(k), str) and v[k] in blocked:
            v.pop(k, None)
            if k == "chartValue":
                v.pop("chartAgg", None)


def project_page(s, p):
    role = s.role(p["id"])
    need(role)
    if not s.role(p.get("parent")):
        p["parent"] = None
    if not s.can_write(p["id"]):
        p["locked"] = True
    if role < FULL or s.u.public:
        p.pop("comments", None)
    if did := p.get("db"):
        if not s.db_role(did):
            p["props"] = {}
            p.pop("db", None)
            p.pop("num", None)
            p.pop("primaryProperties", None)
        else:
            cols = columns(s, did)
            if any(not s.column(did, k) for k in p.get("primaryProperties", [])):
                # A shared view must not disclose a hidden property ID.
                p.pop("primaryProperties", None)
            for k, v in list(p["props"].items()):
                typ = cols.get(k, {}).get("type")
                if (not typ or not s.column(did, k) or typ == "person" and s.u.public
                        or _blank_for_other_type(typ, v)):
                    p["props"].pop(k, None)
                elif typ == "relation":
                    if isinstance(v, list):
                        p["props"][k] = [x for x in v if ident(x) and s.role(x)]
                    else:
                        p["props"].pop(k, None)
    p["blocks"] = [b for b in p["blocks"] if visible_block(s, b)]
    for b in p["blocks"]:
        project_refs(s, b)
        if b["type"] == "database":
            blocked = {k for k in columns(s, b["db"]) if not s.column(b["db"], k)}
            if blocked:
                for v in b["views"]:
                    safe_view(v, blocked)
    return p


def project(s, kind, data):
    return project_page(s, data) if kind == "pages" else project_db(s, data)


def visible_home(s, info):
    # A shared database's records can precede its host in storage order.
    # The link names the landing page. Normal role and visibility checks apply.
    home = s.link["pid"] if s.u.public else info.get("home")
    if not s.role(home) or s.hidden(home):
        return next((k for k in s.pages if s.role(k) and not s.hidden(k)), None)
    return home


def opening(s, target):
    """Project one visible page, and only a bounded plain text excerpt."""
    if s.u.public:
        return None
    if target == "~home":
        prefs = load(s.db.execute("SELECT prefs FROM users WHERE id=?", (s.u.id,)).fetchone()[0])
        target = visible_home(s, prefs)
    if not ident(target) or s.hidden(target) or not s.role(target):
        return None
    row = s.db.execute(
        "SELECT data FROM pages WHERE id=? AND length(CAST(data AS BLOB))<=262144", (target,)
    ).fetchone()
    if not row:
        return None
    page = project_page(s, load(row[0]))
    if page.get("template") or page.get("cover"):
        return None
    lines = []
    for block in page.get("blocks", [])[:6]:
        kind = block["type"]
        if kind not in {"text", "h1", "h2", "h3", "quote", "bullet", "todo", "number"} or block.get("depth"):
            break
        lines.append([kind, text_of(block.get("html", ""))[:180]])
    return dict(id=target, title=page.get("title", "")[:140], icon=(page.get("icon") or "")[:16],
                full=bool(page.get("full")), lines=lines)


def snapshot(s, since=0, access=0, *, sidebar_version=None):
    """The only browser sync interface. Never serve the legacy whole-workspace endpoints here."""
    db, u = s.db, s.u
    rev = current(db)
    full = not since or access != s.access or since > rev
    if full:
        since = 0
    info = load(db.execute("SELECT prefs FROM users WHERE id=?", (u.id,)).fetchone()[0])
    home = visible_home(s, info)
    data = dict(
        schema=1,
        name=workspace_display_name(db, meta(db, "name")) if u.member else "星念笔记 · AstraNoema",
        pages={},
        dbs={},
        home=home,
        favorites=[k for k in info.get("favorites", []) if s.role(k)],
    )
    revisions = {"pages": {}, "dbs": {}}
    page_locks = {}
    for kind, table, check in [("pages", s.pages, s.role), ("dbs", s.dbs, s.db_role)]:
        keys = [k for k, r in table.items() if r["rev"] > since and check(k)]
        for offset in range(0, len(keys), 400):
            batch = keys[offset : offset + 400]
            rows = {
                r["id"]: r
                for r in db.execute(
                    "SELECT id,data,rev FROM " + kind + " WHERE id IN (" + ",".join("?" * len(batch)) + ")",
                    batch,
                )
            }
            for key in batch:
                original = load(rows[key]["data"])
                # project_page also marks pages locked for content-only
                # editors. Keep the explicit document lock separate.
                if kind == "pages" and original.get("locked"):
                    page_locks[key] = True
                data[kind][key] = project(s, kind, original)
                revisions[kind][key] = rows[key]["rev"]
    out = dict(doc=data, rev=rev, access=s.access, full=full, versions=revisions)
    # The server, not the saved draft, proves which epochs only refreshed
    # the primary workspace picker. Never change the wire access cursor.
    if not db.site.workspace_id and u.sid and not u.public and not u.sid.startswith("api:"):
        floor = registry_access_floor(db, s.access)
        if floor < s.access:
            out["registryAccessFloor"] = floor
    # Sidebar edits are private preferences: they do not bump the document
    # revision. A warm start can miss them if another tab saved the layout.
    layout = info.get("sidebar")
    if not u.public and (full or (type(sidebar_version) is int and sidebar_version != (layout or {}).get("version", 0))):
        out["sidebar"] = visible_layout(s, layout)
    if full and not u.public:
        out["outgoing"] = {pid: True for pid in s.outgoing if pid in data["pages"]}
        out["published"] = {pid: expiry for pid, expiry in s.published.items() if pid in data["pages"]}
    if data["pages"] or data["dbs"] or full:
        order = [k for k in s.pages if k in data["pages"]]
        if full:
            data["pages"] = {k: data["pages"][k] for k in order}
        out.update(
            aiBlocked={k: True for k in order if not s.ai_ok(k)}
            if not u.public and s.ai_restricted
            else {},
            records={k: True for k in order if s.pages[k]["dbid"]},
            pageLocks=page_locks,
            roles={k: s.role(k) for k in order},
            areas={k: s.area(k) for k in order},
            owners={k: s.pages[k]["owner"] == u.id for k in order},
            dbRoles={k: s.db_role(k) for k in data["dbs"]},
            rules={k: s.rules[k] for k in data["dbs"] if s.db_role(k) == FULL and k in s.rules},
            schemaLocked={
                k: True
                for k in data["dbs"]
                if u.public or s.db_role(k) < EDIT or s.db_role(k) < FULL and k in s.rules
            },
            readOnly={
                k: [
                    c["id"]
                    for c in d["columns"]
                    if s.column(k, c["id"]) < CONTENT or c["type"] == "person" and u.public
                ]
                for k, d in data["dbs"].items()
            },
        )
    return out


def save_record(db, kind, key, d, rev, owner=None, space=None):
    value = dump(d)
    if kind == "pages":
        validate_page(d)
        db.execute(
            """INSERT INTO pages(id,parent,dbid,owner,space,trash,sort,rev,data) VALUES(?,?,?,?,?,?,(SELECT COALESCE(MAX(sort),0)+1 FROM pages),?,?)
                   ON CONFLICT(id) DO UPDATE SET parent=excluded.parent,dbid=excluded.dbid,space=CASE WHEN excluded.parent IS NULL AND pages.parent IS NULL THEN pages.space END,trash=excluded.trash,rev=excluded.rev,data=excluded.data""",
            (key, d.get("parent"), d.get("db"), owner, space, int(bool(d.get("trash"))), rev, value),
        )
        db.execute(
            "INSERT OR IGNORE INTO creators VALUES(?,?)",
            (key, db.execute("SELECT uid FROM events WHERE rev=?", (rev,)).fetchone()[0]),
        )
        db.execute("DELETE FROM refs WHERE pid=?", (key,))
        refs = set(assets(d))
        db.executemany("INSERT INTO refs VALUES(?,?)", [(key, a) for a in refs])
        db.executemany("INSERT INTO version_refs VALUES(?,?,?)", [(key, a, rev) for a in refs])
        db.executemany("UPDATE media SET stamp=0 WHERE asset=? AND user=?", [(a, owner) for a in refs])
    else:
        validate_db(d)
        db.execute(
            """INSERT INTO dbs VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET rev=excluded.rev,data=excluded.data""",
            (key, d["page"], rev, value),
        )
    db.execute("INSERT INTO versions VALUES(?,?,?,?)", (kind, key, rev, zlib.compress(value.encode(), 3)))
    if rev % 20 == 0:
        db.execute(
            """DELETE FROM versions WHERE kind=? AND id=? AND rev NOT IN
            (SELECT rev FROM versions WHERE kind=? AND id=? ORDER BY rev DESC LIMIT 120)
            AND rev NOT IN (SELECT MAX(v.rev) FROM versions v JOIN events e ON e.rev=v.rev WHERE
                v.kind=? AND v.id=? AND stamp>? GROUP BY stamp/86400000)""",
            (kind, key, kind, key, kind, key, now() - 90 * 86400000),
        )
        if kind == "pages":
            db.execute(
                "DELETE FROM version_refs WHERE pid=? AND rev NOT IN (SELECT rev FROM versions WHERE kind='pages' AND id=?)",
                (key, key),
            )


def seed(db, u):
    a = make_page(
        "欢迎使用星念笔记",
        icon="🧭",
        markdown="在这里写下你的第一条笔记。\n\n## 和别人一起写\n点击右上角的「分享」，邀请协作者，或为这一页创建公开链接。\n\n## 试试 AI\n选中这段文字，使用 AI 校对、解释或重新组织内容。你可以在「设置 → AI 与模型」里添加自己的服务商。",
    )
    rev = event(db, u.id, "创建个人空间")
    save_record(db, "pages", a["id"], a, rev, u.id)
    access_changed(db)


def can_download(s, asset):
    if not isinstance(asset, str) or not re.fullmatch("[a-f0-9]{64}", asset):
        return False
    for (pid,) in s.db.execute("SELECT pid FROM refs WHERE asset=?", (asset,)):
        if s.role(pid) and asset in assets(project_page(s, raw(s.db, "pages", pid))):
            return True
    if not s.u.public:
        for (pid,) in s.db.execute("SELECT DISTINCT pid FROM version_refs WHERE asset=?", (asset,)):
            if s.role(pid) == FULL and s.pages[pid]["owner"] == s.u.id:
                return True
    # Uploads are readable by their creator until linked, then follow page ACLs.
    return bool(
        s.db.execute(
            "SELECT 1 FROM media WHERE user=? AND asset=? AND stamp>?", (s.u.id, asset, now() - 86400000)
        ).fetchone()
    )


def keep_hidden(original, visible, new, key=lambda x: x):
    """Preserve invisible items at their previous neighbours, including hidden children and rows."""
    known = set(map(key, visible))
    incoming = set(map(key, new))
    for i, item in enumerate(original):
        k = key(item)
        if k in known:
            continue
        need(k not in incoming, "存在无权限的引用", 403)
        new.insert(min(i, len(new)), item)
    return new


def previous_database_blocks(s, pid):
    """Allow the author to undo one removal without granting view configuration."""
    row = s.db.execute(
        """SELECT v.rev FROM pages p JOIN events e ON e.rev=p.rev
           JOIN versions v ON v.id=p.id AND v.kind='pages' AND v.rev<p.rev
           WHERE p.id=? AND e.uid=? ORDER BY v.rev DESC LIMIT 1""",
        (pid, s.u.id),
    ).fetchone()
    if not row:
        return {}
    previous = historical(s.db, "pages", pid, row[0])
    visible = project_page(s, copy.deepcopy(previous))
    originals = {b["id"]: b for b in previous["blocks"] if b["type"] == "database"}
    return {b["id"]: (b, originals[b["id"]]) for b in visible["blocks"] if b["id"] in originals}


def overlay(s, kind, old, view, new, creating, layouts=None):
    pid = new["id"]
    if kind == "dbs":
        did = pid
        need(new["page"] == old["page"])
        role = s.db_role(did)
        need(role >= CONTENT)
        changed = {k for k in set(new) | set(view) if view.get(k) != new.get(k)}
        hidden = len(view["columns"]) != len(old["columns"])
        if role < EDIT or s.u.public:
            need(changed <= set(("seq", "order")))
            need(new["seq"] >= old["seq"] and new["seq"] <= old["seq"] + len(creating["pages"]))
        if role < FULL and old.get("locked"):
            need(False, "数据库已锁定")
        if hidden or role < FULL and s.rules.get(did):
            need("columns" not in changed, "此数据库包含受保护属性")
        if changed.intersection({"trash", "removed"}):
            # A filtered projection cannot describe the complete set of rows
            # for a database-wide trash or restore. Removing a block is distinct.
            need(
                not hidden
                and (role == FULL or did not in s.rules)
                and all(view[k] == old[k] for k in ("order", "templates")),
                "当前权限仅可移除页面中的区块，不能回收或恢复整个数据库",
            )
        for k in ("order", "templates"):
            keep_hidden(old[k], view[k], new[k])
        for k in set(old) | set(view):
            if k not in changed and k in old:
                new[k] = old[k]
        return new
    role = s.role(pid)
    if (
        role == CONTENT
        and not old.get("db")
        and not changed_attrs(view, new, (set(view) | set(new)) - {"updated"})
    ):
        return old
    need(s.can_write(pid))
    if old.get("parent") != view.get("parent"):
        need(not new.get("parent"))
        new["parent"] = old["parent"]
    if old.get("parent") != new.get("parent"):
        need(not s.u.public and (role == FULL or bool(old.get("db"))))
    if role < FULL:
        need(not new.get("locked") or new.get("locked") == old.get("locked"))
        if old.get("locked"):
            need(False, "页面已锁定")
        if new.get("trash") != old.get("trash"):
            need(old.get("db") and not s.u.public)
        need(new.get("comments") == view.get("comments"))
        if "comments" in old:
            new["comments"] = old["comments"]
    if old.get("primaryProperties") != view.get("primaryProperties"):
        need(new.get("primaryProperties") == view.get("primaryProperties"))
        new["primaryProperties"] = old["primaryProperties"]
    if s.u.public:
        need(
            not changed_attrs(
                old,
                new,
                [
                    "template",
                    "database",
                    "trash",
                    "parent",
                    "locked",
                    "icon",
                    "cover",
                    "font",
                    "full",
                    "small",
                    "showcase",
                    "coverMode",
                    "primaryProperties",
                    "num",
                    "created",
                ],
            ),
            "匿名访客仅可修改页面内容",
        )
    if did := old.get("db"):
        if not s.db_role(did):
            need(not new.get("props") and not new.get("db"))
            new.update(db=did, props=old["props"])
            if "num" in old:
                new["num"] = old["num"]
        else:
            for k in set(old["props"]) | set(new["props"]):
                if (
                    (k not in new["props"] or k in view["props"])
                    and same_json(view["props"].get(k), new["props"].get(k))
                ):
                    if k in old["props"]:
                        new["props"][k] = old["props"][k]
                    continue
                need(s.column(did, k) >= CONTENT, "属性不可修改")
                if s.u.public:
                    need(columns(s, did).get(k, {}).get("type") != "person")
                if columns(s, did).get(k, {}).get("type") == "relation":
                    original = old["props"].get(k, [])
                    if not isinstance(original, list) and _empty_prop(original):
                        original = []
                    visible, incoming = view["props"].get(k, []), new["props"].get(k, [])
                    if layouts and did in layouts and (
                        k not in layouts[did] or layouts[did][k] != columns(s, did)[k].get("target")
                    ):
                        retained = [i for i in original if not _purged_target(s, did, i)]
                        need(retained == visible, SCHEMA_VALUE_CONFLICT, 409)
                        continue
                    # Check the shape first, regardless of the hidden targets.
                    need(isinstance(incoming, list) and all(ident(i) for i in incoming), "关联记录格式无效", 422)
                    restored = keep_hidden(original, visible, incoming)
                    if restored:
                        new["props"][k] = restored
    need(old.get("db") == new.get("db"))
    originals = {b["id"]: b for b in old["blocks"]}
    displayed = {b["id"]: b for b in view["blocks"]}
    previous = None
    for i, b in enumerate(new["blocks"]):
        before = displayed.get(b["id"])
        if before == b:
            new["blocks"][i] = originals[b["id"]]
        elif b["type"] == "database" and b["db"] not in creating["dbs"]:
            db_role = s.db_role(b["db"])
            need(not s.u.public and db_role >= EDIT)
            if db_role < FULL and s.rules.get(b["db"]):
                need(role >= EDIT and b["id"] not in originals)
                if previous is None:
                    previous = previous_database_blocks(s, pid)
                prior = previous.get(b["id"])
                need(prior and prior[0] == b)
                new["blocks"][i] = prior[1]
                continue
        elif b["type"] in ("page", "link"):
            need(not s.u.public and (s.role(b["page"]) or b["page"] in creating["pages"]))
        if before != b:
            restore_refs(s, originals.get(b["id"], {}), before or {}, b)
    remaining = {b["id"] for b in new["blocks"]}
    for bid in displayed.keys() - remaining:
        restore_refs(s, originals[bid], displayed[bid], {})
    if role < EDIT or s.u.public:
        for typ in ["database", "page", "link"]:
            need(
                [b for b in view["blocks"] if b["type"] == typ]
                == [b for b in new["blocks"] if b["type"] == typ]
            )
    keep_hidden(old["blocks"], view["blocks"], new["blocks"], lambda b: b["id"])
    return new


def changed_attrs(a, b, keys):
    return any(a.get(k) != b.get(k) for k in keys)


def pinned_pages(db):
    for r in db.execute("SELECT prefs FROM users WHERE disabled=0"):
        prefs = load(r[0], {})
        yield prefs.get("home")
        yield from prefs.get("favorites", [])
    for r in db.execute(
        """SELECT pid FROM access_links WHERE expires>?
           UNION SELECT a.pid FROM acl a WHERE a.role>0 AND (
               a.subject='members'
               OR EXISTS (SELECT 1 FROM users u WHERE u.id=a.subject AND u.disabled=0 AND u.kind!='anonymous')
               OR EXISTS (SELECT 1 FROM spaces s WHERE s.id=a.subject)
           )
           UNION SELECT pid FROM invites WHERE expires>?""",
        (now(), now()),
    ):
        yield r[0]


def keep_referenced(s, before, pending):
    """Recheck block cascades against the whole workspace, including hidden inbound links."""
    db = s.db
    pages, dbs = pending["pages"], pending["dbs"]
    if not any(v is None or v.get("trash") for group in (pages, dbs) for v in group.values()):
        return False
    # The source may have disappeared in a previous commit. A later removal
    # of a view, record link or relation is still only a proposed cascade.
    pp, removed_from = set(), {}
    dd = {
        did for did, item in dbs.items()
        if item and item.get("trash") and did in s.dbs and not raw(db, "dbs", did).get("trash")
    }
    for pid, old in before.items():
        new = pages.get(pid)
        if not new or new.get("trash"):
            continue
        remaining = {b["id"] for b in new["blocks"]}
        remaining_pages = {b["page"] for b in new["blocks"] if b["type"] == "page" and b.get("page")}
        for b in old["blocks"]:
            if b["id"] in remaining or b.get("linked"):
                continue
            if b["type"] == "page" and (pages.get(b["page"]) or {}).get("trash"):
                pp.add(b["page"])
                if b["page"] not in remaining_pages:
                    removed_from[b["page"]] = pid
    # Trashing the host or emptying Trash cannot detach an externally used
    # database without changing its permission owner. Refuse that transaction.
    hosts = {
        key for key, p in pages.items()
        if key not in pp and key in s.pages and (
            p is None or (p.get("trash") and not s.pages[key]["trash"] and p.get("db") not in dd)
        )
    }
    protected_hosts = {key for key, d in dbs.items() if d is None}
    if hosts:
        for did, table in s.dbs.items():
            pid = table["page"]
            seen = set()
            while pid in s.pages and pid not in seen:
                if pid in hosts:
                    protected_hosts.add(did)
                    break
                seen.add(pid)
                pid = s.pages[pid]["parent"]
    dd.update(protected_hosts)
    if not pp and not dd:
        return False
    all_pages = {k: load(v) for k, v in db.execute("SELECT id,data FROM pages")}
    all_dbs = {k: load(v) for k, v in db.execute("SELECT id,data FROM dbs")}
    for key, v in pages.items():
        if v and key not in pp and v.get("db") not in dd:
            all_pages[key] = v
        if v is None and key in all_pages:
            # A retained link can point several levels below a trashed row.
            # Keep its path for incoming links, never its outgoing edges.
            old = all_pages[key]
            all_pages[key] = dict(parent=old.get("parent"), db=old.get("db"), blocks=[], props={})
    for key, v in dbs.items():
        if v and key not in dd:
            all_dbs[key] = v
        if v is None and key in all_dbs:
            all_dbs[key] = dict(page=all_dbs[key]["page"], columns=[])
    protected = referenced_nodes(all_pages, all_dbs, pp, dd, pinned_pages(db))
    need(
        not any(kind == "database" and key in protected_hosts for kind, key in protected),
        "数据库仍被引用，请先移除相关引用再删除",
        409,
    )
    detached = False
    for kind, key in protected:
        if kind == "page":
            pages[key].pop("trash", None)
            pages[key].pop("removedAt", None)
            pages[key].pop("removedSlot", None)
            if (
                removed_from.get(key)
                and pages[key].get("parent") == removed_from[key]
                and not pages[key].get("db")
                and s.u.member
                and s.role(key) == FULL
                and s.area(removed_from[key]) == "mine"
            ):
                # On shared pages detaching a retained child would also
                # remove access inherited by readers of its linked views.
                pages[key]["parent"] = None
                detached = True
        else:
            d = dbs[key]
            stamp = d.pop("trash")
            d.pop("removed", None)
            for p in pages.values():
                if p and p.get("db") == key and p.get("trash") == stamp:
                    p.pop("trash")
    return detached


RESERVED_SPACE_IDS = frozenset({"private", "mine", "shared"})


def _create_in_space(s, m):
    """Validate optional commit.createInSpace for atomic new-page creation in a teamspace."""
    spec = m.get("createInSpace")
    if spec is None:
        return None
    need(
        isinstance(spec, dict)
        and set(spec) == {"page", "space"}
        and ident(spec["page"])
        and ident(spec["space"]),
        "创建空间参数无效",
        400,
    )
    page, space = spec["page"], spec["space"]
    pages = m.get("delta", {}).get("pages")
    target = pages.get(page) if isinstance(pages, dict) else None
    need(
        isinstance(target, dict)
        and target.get("id") == page
        and target.get("parent") is None
        and target.get("db") is None
        and not target.get("trash"),
        "创建空间目标页面无效",
        400,
    )
    need(not s.u.public and s.u.member)
    need(space not in RESERVED_SPACE_IDS, "目标不是团队空间", 400)
    need(s.spaces.get(space, 0) >= EDIT)
    row = s.db.execute("SELECT kind FROM spaces WHERE id=?", (space,)).fetchone()
    need(row is not None)
    need(row["kind"] == "space", "目标不是团队空间", 400)
    exists = page in s.pages or bool(s.db.execute("SELECT 1 FROM pages WHERE id=?", (page,)).fetchone())
    if exists:
        need(s.role(page))
        need(False, "仅新建页面可在提交时直接归入团队空间", 409)
    return page, space


def save(s, m, *, strict=False, inline_site=None):
    db, u = s.db, s.u
    validate(m)
    changes = m.get("delta", {})
    vs = m.get("versions", {})
    need(
        isinstance(changes, dict)
        and isinstance(vs, dict)
        and set(changes) <= set(("name", "home", "favorites", "page_order", *FIELDS)),
        "提交格式无效",
        422,
    )
    if inline_site is not None:
        need(not u.public)
    rid = m.get("request")
    if rid is not None:
        need(ident(rid))
        # Earlier releases compare the exact request. Like Rust, keep that
        # fingerprint and compare outer field order separately for new receipts.
        fingerprint = digest(dump(m))
        envelope = digest(dump(dict(sorted(m.items()))))
        receipt = db.execute("SELECT * FROM receipts WHERE uid=? AND request=?", (u.id, rid)).fetchone()
        if receipt:
            saved = load(receipt["result"])
            need(fingerprint == receipt["fingerprint"] or envelope == saved.get("envelope"), "操作标识已使用", 409)
            return {"rev": saved["rev"], "duplicate": True}
    need(
        all(isinstance(changes.get(k, {}), dict) and isinstance(vs.get(k, {}), dict) for k in FIELDS),
        "提交格式无效",
        422,
    )
    create_in_space = _create_in_space(s, m)
    # Compare retries against the submitted versions, before rebasing
    # changes onto the current revision inside this same transaction.
    if inline_site is not None:
        from .conflicts import guard_write, rebase_writes

        rebase_writes(s, m)
        guard_write(inline_site, s, changes)
    tables = {"pages": s.pages, "dbs": s.dbs}
    creating = {k: set(changes.get(k, {})) - tables[k].keys() for k in FIELDS}
    pending = {k: {} for k in FIELDS}
    # New roots carry role, area and owner in their revision delta. Existing
    # permission changes still invalidate the ACL epoch below.
    policy = False
    before = {}
    layouts = relation_layouts(s, changes.get("dbs", {}))
    checked_sources = set()
    # Make changes against exactly the projection this user was allowed to see.
    for kind in FIELDS:
        for key, d in changes.get(kind, {}).items():
            need(ident(key))
            exists = key in tables[kind]
            if exists:
                need(s.role(key) if kind == "pages" else s.db_role(key))
            if d is None:
                need(exists and not u.public)
                need(
                    vs.get(kind, {}).get(key) == tables[kind][key]["rev"],
                    "内容已有更新，请重新确认删除",
                    409,
                )
                if kind == "pages":
                    dbid = s.pages[key]["dbid"]
                    purging_parent_db = (
                        bool(dbid)
                        and dbid in changes.get("dbs", {})
                        and changes["dbs"][dbid] is None
                        and s.db_role(dbid) == FULL
                    )
                    need(
                        (s.pages[key]["owner"] == u.id or purging_parent_db) and s.hidden(key),
                        "请先放入回收站",
                    )
                else:
                    need(
                        s.db_role(key) == FULL
                        and raw(db, kind, key).get("trash")
                        or s.db_role(key) == FULL
                        and s.dbs[key]["page"] in changes.get("pages", {})
                        and not changes["pages"][s.dbs[key]["page"]]
                    )
                pending[kind][key] = None
                policy = True
                continue
            need(isinstance(d, dict) and d.get("id") == key, "ID 不匹配", 422)
            if not exists:
                need(not vs.get(kind, {}).get(key), "内容已被移除", 409)
                need(
                    not db.execute("SELECT 1 FROM versions WHERE kind=? AND id=?", (kind, key)).fetchone(),
                    "无法重用已删除的 ID",
                    409,
                )
                if kind == "pages" and d.get("trash"):
                    policy = True
            else:
                base = vs.get(kind, {}).get(key)
                cur = tables[kind][key]["rev"]
                need(type(base) == int, "请刷新后再试", 409)
                old = raw(db, kind, key)
                if kind == "pages":
                    before[key] = old
                view = project(s, kind, copy.deepcopy(old))
                if base != cur:
                    need(not strict, "内容已变化，请重新预览", 409)
                    previous = project(s, kind, historical(db, kind, key, base))
                    if kind == "pages":
                        need(not view.get("trash") or previous.get("trash"), "页面已移入回收站", 409)
                    d = merge(previous, d, view)
                if kind == "pages":
                    validate_page(d)
                else:
                    validate_db(d)
                d = overlay(s, kind, old, view, d, creating, layouts)
                if kind == "pages":
                    # A source can be locked after a drag starts but before
                    # this commit. Use the actual source, not a linked view
                    # or the read-only projection of a content-only member.
                    did = old.get("db")
                    if did and not same_json(old["props"], d["props"]) and s.role(key) < FULL:
                        source = s.dbs[did]["page"]
                        if source not in checked_sources:
                            need(not raw(db, "pages", source).get("locked"), "页面已锁定")
                            checked_sources.add(source)
                    if changed_attrs(d, old, ["parent", "trash", "db"]):
                        policy = True
                    if d.get("db") in s.rules:
                        field = s.rules[d["db"]].get("person")
                        if field and d["props"].get(field) != old["props"].get(field):
                            policy = True
                if same_json(d, old):
                    continue
            if kind == "pages":
                validate_page(d)
            else:
                validate_db(d)
            pending[kind][key] = d
    if keep_referenced(s, before, pending):
        policy = True
    parents = {i: r["parent"] for i, r in s.pages.items()}
    for key, d in pending["pages"].items():
        if d is None:
            parents.pop(key, None)
        else:
            parents[key] = d.get("parent")

    def page_db(k):
        if k in pending["pages"]:
            return (pending["pages"][k] or {}).get("db")
        if k in s.pages:
            return s.pages[k]["dbid"]

    def database(k):
        if k in pending["dbs"]:
            return pending["dbs"][k]
        return raw(db, "dbs", k) if k in s.dbs else None

    for did, d in pending["dbs"].items():
        if d is None:
            need(not any(page_db(k) == did for k in parents), "请同时处理数据库记录", 422)
            continue
        if did in creating["dbs"]:
            need(not u.public and (d["page"] in creating["pages"] or s.role(d["page"]) >= EDIT))
        need(d["page"] in parents)
        for k in d["order"] + d["templates"]:
            need(page_db(k) == did, "记录所属数据库不正确", 422)
        if did in s.dbs:
            old = raw(db, "dbs", did)
            for k in set(old["order"] + old["templates"]) - set(d["order"] + d["templates"]):
                need(
                    k not in parents or (pending["pages"].get(k) or {}).get("trash"),
                    "不能直接移除记录",
                    422,
                )
            # Allocate a unique sequential record number even after simultaneous inserts.
            seq = old["seq"]
            for record in d["order"]:
                if record in creating["pages"]:
                    seq += 1
                    pending["pages"][record]["num"] = seq
            d["seq"] = max(seq, d["seq"])
            if d["columns"] != old["columns"]:
                policy = True
                types = {c["id"]: c["type"] for c in d["columns"]}
                rule = s.rules.get(did, {})
                if rule.get("person") and rule["person"] != "@creator":
                    need(types.get(rule["person"]) == "person", "需要先解除人员权限规则", 409)
                need(all(k in types or spec == {"default": EDIT, "grants": {}}
                         for k, spec in rule.get("columns", {}).items()), "需要先解除列权限规则", 409)
                _check_column_changes(s, db, did, old, d, pending["pages"], creating["pages"], page_db)
        need(not list(assets(d)), "附件应放在实际页面或记录中", 422)
    for key, d in pending["pages"].items():
        if d is None:
            need(key not in parents.values(), "请同时处理所有子页面", 422)
            need(
                not any(t["page"] == key and pending["dbs"].get(did, {}) is not None for did, t in s.dbs.items()),
                "请同时处理页面内的数据库",
                422,
            )
            continue
        parent = d.get("parent")
        new = key in creating["pages"]
        old = raw(db, "pages", key) if not new else {}
        prev_assets = set(assets(old))
        for asset in set(assets(d)) - prev_assets:
            need(re.fullmatch("[a-f0-9]{64}", asset) and can_download(s, asset), "没有此附件的使用权限")
            if u.public:
                need(s.link["uploads"])
        if new or parent != old.get("parent"):
            if not parent:
                need(u.member and not d.get("db"))
            else:
                need(parent in parents)
                if parent not in creating["pages"]:
                    need(s.role(parent) >= (CONTENT if d.get("db") else EDIT))
                seen = {key}
                dest = parent
                while dest:
                    need(dest not in seen and len(seen) < 128 and dest in parents, "页面循环嵌套", 422)
                    seen.add(dest)
                    dest = parents[dest]
            if u.public:
                need(new and d.get("db") and s.link["records"] and not d.get("template"))
            if new and not u.member:
                need(not d.get("comments") and not d.get("trash") and not d.get("locked"))
        if did := d.get("db"):
            data = database(did)
            need(data and (parent == data["page"] or page_db(parent) == did))
            if new:
                need(did in creating["dbs"] or s.db_role(did) >= CONTENT)
                need(key in data["order"] + data["templates"], "记录缺少数据库索引", 422)
                need(
                    not d.get("template")
                    or did in creating["dbs"]
                    or s.db_role(did) >= EDIT
                    and not u.public
                )
            for k, v in d["props"].items():
                if not new and k in old["props"] and same_json(old["props"][k], v):
                    continue
                col = next((c for c in data["columns"] if c["id"] == k), None)
                need(col and s.column(did, k) >= CONTENT, "没有权限修改这个字段")
                cell(col, v)
                if col["type"] == "person":
                    need(
                        not u.public
                        and isinstance(v, list)
                        and all(
                            ident(i)
                            and db.execute(
                                "SELECT 1 FROM users WHERE id=? AND disabled=0 AND kind!='anonymous'", (i,)
                            ).fetchone()
                            for i in v
                        )
                    )
                if col["type"] == "relation":
                    previous = old.get("props", {}).get(k)
                    previous_ids = previous if isinstance(previous, list) else ()
                    need(
                        isinstance(v, list)
                        and all(
                            ident(i)
                            and (
                                i in previous_ids
                                or (s.role(i) or i in creating["pages"])
                                and page_db(i) == col.get("target")
                            )
                            for i in v
                        )
                    )
            if new and did in s.rules and s.db_role(did) < FULL and s.rules[did].get("onlyAssigned"):
                field = s.rules[did].get("person")
                if field:
                    need(not u.public, "此数据库只允许有负责人的记录")
                    if field != "@creator":
                        d["props"][field] = [u.id]
        if new:
            for b in d["blocks"]:
                restore_refs(s, {}, {}, b)
                if u.public:
                    need(b["type"] not in ("database", "page", "link"))
                if b["type"] == "database":
                    need(b["db"] in creating["dbs"] or s.db_role(b["db"]))
                if b["type"] in ("page", "link"):
                    need(b["page"] in creating["pages"] or s.role(b["page"]))
    label = text(m.get("label", "编辑"), 500, True)
    rev = event(db, u.id, label)
    for kind in FIELDS:
        for k, d in pending[kind].items():
            if d is None:
                db.execute("DELETE FROM " + kind + " WHERE id=?", (k,))
                if kind == "pages":
                    revoke_links(db, page=k)
                    for table in (
                        "refs",
                        "version_refs",
                        "creators",
                        "ai_private",
                        "acl",
                        "invites",
                        "watch",
                        "discussion",
                        "requests",
                        "inbox",
                    ):
                        db.execute("DELETE FROM " + table + " WHERE pid=?", (k,))
                else:
                    db.execute("DELETE FROM rules WHERE dbid=?", (k,))
                db.execute("DELETE FROM versions WHERE kind=? AND id=?", (kind, k))
                db.execute("INSERT INTO versions VALUES(?,?,?,NULL)", (kind, k, rev))
                continue
            owner = u.id
            if kind == "pages" and k in creating[kind]:
                parent = d.get("parent")
                while parent in creating["pages"]:
                    parent = parents[parent]
                if parent:
                    owner = s.pages[parent]["owner"]
            if kind == "pages" and k in before:
                update_anchors(db, k, before[k], d)
            space = (
                create_in_space[1]
                if create_in_space is not None and kind == "pages" and k == create_in_space[0]
                else None
            )
            save_record(db, kind, k, d, rev, owner, space)
    for d in pending["pages"].values():
        if d:
            db.executemany(
                "UPDATE media SET stamp=0 WHERE user=? AND asset=?", [(u.id, a) for a in set(assets(d))]
            )
    if "page_order" in changes and u.member:
        order = changes["page_order"]
        need(isinstance(order, list) and all(ident(k) for k in order))
        # A child can become a root in this same commit. Only include existing
        # pages belonging to this user that are roots after the move.
        roots = [k for k, r in s.pages.items() if r["owner"] == u.id and k in parents and not parents[k]]
        mine = set(roots)
        requested = [p for p in order if p in mine]
        if requested != roots and len(requested) == len(roots) and set(requested) == mine:
            db.executemany(
                "UPDATE pages SET sort=? WHERE id=? AND owner=? AND parent IS NULL",
                [(i, p, u.id) for i, p in enumerate(requested)],
            )
            policy = True
    if "name" in changes:
        need(u.admin)
        db.execute("UPDATE meta SET v=? WHERE k='name'", (text(changes["name"], 100),))
    if ("home" in changes or "favorites" in changes) and not u.public:
        prefs = load(db.execute("SELECT prefs FROM users WHERE id=?", (u.id,)).fetchone()[0])
        if "home" in changes:
            k = changes["home"]
            need(k is None or s.role(k) or k in creating["pages"])
            prefs["home"] = k
        if "favorites" in changes:
            need(isinstance(changes["favorites"], list))
            prefs["favorites"] = [k for k in changes["favorites"] if s.role(k) or k in creating["pages"]]
        db.execute("UPDATE users SET prefs=? WHERE id=?", (dump(prefs), u.id))
    if policy:
        access_changed(db)
    if pending["pages"]:
        from .social import notify_edits

        notify_edits(s, pending["pages"], before)
    result = dict(rev=rev)
    if rid:
        db.execute("INSERT INTO receipts VALUES(?,?,?,?)", (u.id, rid, fingerprint, dump(result | {"envelope": envelope})))
        db.execute(
            "DELETE FROM receipts WHERE uid=? AND instr(request, ':')=0 AND rowid NOT IN (SELECT rowid FROM receipts WHERE uid=? AND instr(request, ':')=0 ORDER BY rowid DESC LIMIT 512)",
            (u.id, u.id),
        )
    return result


def history(s, pid, rev=None, limit=200):
    need(not s.u.public and s.role(pid) == FULL)
    if rev is not None:
        return project_page(s, historical(s.db, "pages", pid, rev))
    return [
        dict(r)
        for r in s.db.execute(
            """SELECT v.rev,e.label,e.stamp,u.name FROM versions v JOIN events e ON e.rev=v.rev
        LEFT JOIN users u ON u.id=e.uid WHERE v.id=? AND v.kind='pages' ORDER BY v.rev DESC LIMIT ?""",
            (pid, limit),
        )
    ]


def block_last_edit(s, pid, bid):
    """Return a block's edit only when the retained snapshots show the change."""
    need(not s.u.public and s.role(pid) == FULL)
    need(ident(bid), "区块标识无效", 422)
    revisions = s.db.execute(
        """SELECT v.rev,v.data,e.stamp,u.name FROM versions v JOIN events e ON e.rev=v.rev
           LEFT JOIN users u ON u.id=e.uid WHERE v.kind='pages' AND v.id=?
           ORDER BY v.rev DESC LIMIT 24""",
        (pid,),
    )
    edit = None
    page_rev = None
    remaining = 12 << 20
    for row in revisions:
        if row["data"] is None:
            return edit
        decoded = zlib.decompressobj()
        data = decoded.decompress(row["data"], remaining + 1)
        remaining -= len(data)
        if remaining < 0 or not decoded.eof:
            return None
        block = next((b for b in load(data)["blocks"] if b["id"] == bid), None)
        if edit is None:
            if block is None:
                return None
            selected = block
            page_rev = row["rev"]
        elif block != selected:
            return edit
        edit = dict(stamp=row["stamp"], name=row["name"], pageRev=page_rev)
    return None
