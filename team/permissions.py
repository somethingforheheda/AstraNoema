"""Explain an effective grant without returning another account's workspace."""

from .access import Scope, account, sharing_target
from .core import EDIT, FULL, level, need
from .workspace import project_db, project_page, raw


def describe(s, pid):
    r = s.pages[pid]
    why = []
    if r["owner"] == s.u.id and s.u.member:
        why.append(["页面所有者", FULL])
    if r["parent"] and r["inherit"] and s.role(r["parent"]):
        why.append(["继承父页面", s.role(r["parent"])])
    if not r["parent"] and r["space"] in s.spaces:
        why.append(["所属团队空间", s.spaces[r["space"]]])
    for target, role in s.db.execute("SELECT subject,role FROM acl WHERE pid=?", (pid,)):
        if target == s.u.id:
            why.append(["直接授权", role])
        if target == "members" and s.u.member:
            why.append(["工作区全体成员", role])
        if target in s.spaces:
            why.append(["群组或团队授权", role])
    if r["dbid"] and s.role(pid) and s.u.id in s.assignments.get(pid, []):
        why.append(["记录分配", s.rules[r["dbid"]]["assigned"]])
    return why


def preview(s, m):
    db = s.db
    pid = m["page"]
    need(s.u.member and s.role(pid) == FULL)
    target = sharing_target(db, m["target"])
    view = Scope(db, target, s)
    role = view.role(pid)
    need(
        not target.public
        and (
            target.member or role
            or db.execute("SELECT 1 FROM requests WHERE pid=? AND user=?", (pid, target.id)).fetchone()
            or db.execute("SELECT 1 FROM acl WHERE pid=? AND subject=?", (pid, target.id)).fetchone()
        )
    )
    result = dict(
        role=role, name=target.name, why=describe(view, pid) if role else [], tables=[], childCount=0
    )
    if "proposedRole" in m:
        # Simulate changing this one direct grant on a fresh resolver. Never
        # change the stored ACL or return data from the hypothetical scope.
        new = level(m["proposedRole"], FULL if target.member else EDIT)
        proposed = Scope(db, target, s)
        remaining = [
            value for subject, value in db.execute("SELECT subject,role FROM acl WHERE pid=?", (pid,))
            if subject != target.id and (subject in proposed.spaces or subject == "members" and target.member)
        ]
        if new:
            remaining.append(new)
        proposed.grants[pid] = remaining
        result.update(afterRole=proposed.role(pid), access=s.access)
        return result
    if not role:
        return result
    page = project_page(view, raw(db, "pages", pid))
    result["childCount"] = sum(b["type"] == "page" and s.role(b["page"]) > 0 for b in page["blocks"])
    for b in page["blocks"]:
        if b["type"] != "database" or s.db_role(b["db"]) != FULL:
            continue
        did = b["db"]
        data = project_db(view, raw(db, "dbs", did))
        rows = [item for item in data["order"] if s.role(item) and not view.hidden(item)]
        source = s.dbs[did]["page"]
        source_locked = bool(raw(db, "pages", source).get("locked"))
        writable = not source_locked and any(
            view.can_write(item) and not raw(db, "pages", item).get("locked") for item in rows
        )
        add = view.db_role(did) >= 3 and not source_locked and (not data.get("locked") or view.db_role(did) == FULL)
        cols = [
            dict(name=c["name"], edit=(writable or add) and view.column(did, c["id"]) >= 3
                 and c["type"] not in ("formula", "rollup", "created", "updated", "id"))
            for c in data["columns"]
        ]
        result["tables"].append(
            dict(
                title=data["title"],
                source=did,
                role=view.db_role(did),
                linked=bool(b.get("linked")),
                add=add,
                edit=writable,
                rows=len(rows),
                columns=cols,
                samples=[raw(db, "pages", i)["title"] for i in rows[:4]],
            )
        )
    return result


def move_preview(s, m):
    pid = m["page"]
    dest = m.get("space") or None
    need(
        s.u.member
        and s.role(pid) == FULL
        and s.pages[pid]["owner"] == s.u.id
        and not s.pages[pid]["parent"]
    )
    need(not dest or s.spaces.get(dest, 0) >= EDIT)
    before = s.pages[pid]["space"]

    def members(space):
        if not space:
            return {}
        return dict(s.db.execute("SELECT user,role FROM membership WHERE space=?", (space,)))

    src, after = members(before), members(dest)
    affected = []
    for key in sorted(set(src) | set(after)):
        if key == s.u.id:
            continue
        row = s.db.execute(
            "SELECT name,kind FROM users WHERE id=? AND disabled=0 AND kind!='guest'", (key,)
        ).fetchone()
        if not row:
            continue
        user = account(s.db, key)
        t = Scope(s.db, user, s)
        was = t.role(pid)
        direct = max(t.grants.get(pid, []), default=0)
        new = max(after.get(key, 0), direct)
        if was != new:
            affected.append(dict(name=user.name, old=was, role=new))
    return dict(changes=affected, access=s.access)


def public_preview(s, m, *, general=None):
    """Dry-run the same role resolver used for a real visit. No link or account is created."""
    from .core import Actor, digest, dump
    from .workspace import assets

    pid = m["page"]
    need(s.u.member and s.role(pid) == FULL and s.pages[pid]["owner"] == s.u.id and not s.hidden(pid))
    role = level(m["role"], EDIT)
    need(role in (1, 2, 4))
    link = dict(
        pid=pid,
        role=role,
        children=bool(m.get("children")),
        records=bool(m.get("records")),
        uploads=role == EDIT and bool(m.get("uploads")),
    )
    user = Actor("preview-anonymous", "访客", "anonymous")
    # The save command chooses the resolver. A preview only requests a scope.
    if general is None:
        general = m.get("general") is True
    scope = Scope(s.db, user, s, public_preview=dict(link, general=general))
    need(scope.role(pid), "当前记录的权限限制了匿名访问，请核对数据库权限", 409)
    pages, rows, files, dbs = [], [], set(), set()
    state = []
    files_on = {row[0] for row in s.db.execute("SELECT DISTINCT pid FROM refs")}
    for key, r in scope.pages.items():
        if not scope.role(key):
            continue
        state.append((key, r["rev"]))
        if key != pid:
            if r["dbid"]:
                rows.append(key)
            else:
                pages.append(key)
        if key in files_on:
            files.update(assets(project_page(scope, raw(s.db, "pages", key))))
    for key, d in scope.dbs.items():
        if scope.db_role(key):
            dbs.add(key)
            state.append((key, d["rev"]))
    source = raw(s.db, "pages", pid)
    missing = sum(b["type"] == "database" and b["db"] not in dbs for b in source["blocks"])
    fingerprint = digest(dump([s.access, link, state]))
    return dict(
        children=len(pages),
        records=len(rows),
        files=len(files),
        databases=len(dbs),
        missing=missing,
        total=1 + len(pages) + len(rows),
        scopeHash=fingerprint,
    )


def public_paths(s, pid):
    """Other active links the owner can manage. Never return another link code."""
    from .core import Actor, now

    if s.pages[pid]["owner"] != s.u.id or s.hidden(pid) or not s.published:
        return []
    visitor = Actor("preview-anonymous", "访客", "anonymous")

    def project(**args):
        return Scope(s.db, visitor, s, public_preview=args)

    # Ask the same resolver as a visit. In particular a database row is
    # not an ordinary child and an unrelated linked view grants nothing.
    def scope(children=False, records=False, general=False):
        return project(pid=pid, role=1, children=children, records=records, general=general)

    subtree = scope(True, True)
    pages = records = ordinary = None
    parents = set()
    parent = pid
    while parent in s.pages and s.pages[parent]["inherit"]:
        parent = s.pages[parent]["parent"]
        if not parent or parent in parents:
            break
        parents.add(parent)
    paths = []
    for entry in s.db.execute(
        """SELECT pid,role,children,records,general,expires FROM access_links
           WHERE creator=? AND pid<>? AND expires>? ORDER BY pid,general""",
        (s.u.id, pid, now()),
    ):
        other = entry["pid"]
        if other not in s.published or s.hidden(other):
            continue
        up = other in parents
        if not up and not subtree.role(other):
            continue
        actor = project(**dict(entry))
        if not actor.role(other) or (up and not actor.role(pid)):
            continue
        item = dict(
            up=up, title=(raw(s.db, "pages", other).get("title") or "")[:80],
            role=entry["role"], general=bool(entry["general"]), expires=entry["expires"],
        )
        if not up:
            pages = pages or scope(True)
            records = records or scope(False, True)
            ordinary = ordinary or scope(False, True, True)
            item.update(children=not records.role(other), records=not pages.role(other),
                        ordinary=bool(ordinary.role(other)))
        paths.append(item)
    return paths
