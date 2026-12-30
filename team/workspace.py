"""Read and project only notebook data visible to the AI request."""

import zlib

from .core import FULL, ident, load, need
from .inline_refs import project_refs

FIELDS = ("pages", "dbs")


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
