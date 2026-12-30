"""Read authenticated membership and restrict AI sources to the current user."""

from collections import defaultdict
from functools import cached_property

from .core import CONTENT, EDIT, FULL, VIEW, Actor, current, digest, load, meta, need, now
from .portraits import guest_key

DAY = 86400000


def _enabled_account(db, account_id):
    row = db.execute("SELECT * FROM users WHERE id=? AND disabled=0", (account_id,)).fetchone()
    if not row:
        return None
    code = guest_key(row["id"]) if row["kind"] == "anonymous" else load(row["prefs"]).get("portrait", "")
    return Actor(row["id"], row["name"], row["kind"], portrait=code)


def account(db, account_id):
    user = _enabled_account(db, account_id)
    need(user, "登录已过期", 401)
    return user


def identify(db, token):
    need(token, "请先登录", 401)
    sid = digest(token)
    row = db.execute(
        "SELECT u.id,u.name,u.kind,s.share,json_extract(u.prefs,'$.portrait') AS portrait FROM sessions s JOIN users u ON u.id=s.user WHERE sid=? AND expires>? AND u.disabled=0",
        (sid, now()),
    ).fetchone()
    need(row, "请重新登录", 401)
    need(not row["share"] and row["kind"] != "anonymous", "请重新登录", 401)
    return Actor(row["id"], row["name"], row["kind"], sid, "", row["portrait"] or "")


def identify_federated(db, primary_actor):
    # Invitations in other workspaces can create unrelated accounts with the same name.
    row = db.execute(
        "SELECT id,name,kind,prefs FROM users WHERE id=? AND disabled=0 AND kind!='anonymous'",
        (primary_actor.id,),
    ).fetchone()
    need(row, "请先登录此工作空间", 401)
    portrait = load(row["prefs"]).get("portrait", "")
    return Actor(row["id"], row["name"], row["kind"], primary_actor.sid, "", portrait)


PAGE_META = "SELECT id,owner,dbid,parent,space,inherit,trash,rev FROM pages"
DB_META = "SELECT id,page,rev FROM dbs"


def metadata(db, epoch):
    """Permission-independent page index, keyed to the current SQLite snapshot.

    Role maps, memberships, the content itself and user data are never cached. Only
    append/edit commits can reuse the previous index. Removals or changes of
    parent, access, sort order or rules bump the access epoch.
    """
    site = getattr(db, "site", None)
    if site is None:
        return (
            {r["id"]: r for r in db.execute(PAGE_META + " ORDER BY sort,rowid")},
            {r["id"]: r for r in db.execute(DB_META)},
            {r[0]: load(r[1]) for r in db.execute("SELECT dbid,data FROM rules")},
        )
    rev = current(db)
    key = (epoch, rev)
    with site.catalog_lock:
        cache = site.catalog
        if cache is not None and cache[0] == key:
            return cache[1]
        if cache is not None and cache[0][0] == epoch and cache[0][1] < rev:
            stamp = cache[0][1]
            pages, dbs, rules = cache[1]
            pages = pages.copy()
            dbs = dbs.copy()
            pages.update(
                (r["id"], r) for r in db.execute(PAGE_META + " WHERE rev>? ORDER BY sort,rowid", (stamp,))
            )
            dbs.update((r["id"], r) for r in db.execute(DB_META + " WHERE rev>?", (stamp,)))
        else:
            pages = {r["id"]: r for r in db.execute(PAGE_META + " ORDER BY sort,rowid")}
            dbs = {r["id"]: r for r in db.execute(DB_META)}
            rules = {r[0]: load(r[1]) for r in db.execute("SELECT dbid,data FROM rules")}
        result = pages, dbs, rules
        # Publish writes only after COMMIT. A failed transaction must never escape.
        if db.total_changes:
            db.pending = (db.total_changes, (key, result))
        elif cache is None or cache[0] < key:
            site.catalog = key, result
        return result


class Scope:
    """Compute a user's projection from metadata. An anonymous link never inherits account access."""

    def __init__(self, db, u, catalog=None, *, public_preview=None):
        self.db, self.u = db, u
        self.access = int(meta(db, "access"))
        # Reuse only immutable metadata inside the very same read transaction.
        if catalog is not None:
            assert db is catalog.db
            self.pages, self.dbs, self.rules = catalog.pages, catalog.dbs, catalog.rules
            self.assignments = catalog.assignments
        else:
            self.pages, self.dbs, self.rules = metadata(db, self.access)
            self.assignments = {}
        self.spaces = (
            dict(db.execute("SELECT space,role FROM membership WHERE user=?", (u.id,))) if u.member else {}
        )
        self.grants = defaultdict(list)
        self.link = None
        self.general_pages = self.general_dbs = None
        if u.public:
            self.link = (
                public_preview
                or db.execute("SELECT * FROM access_links WHERE id=? AND expires>?", (u.share, now())).fetchone()
            )
            need(self.link, "分享链接已关闭或过期", 410)
            need(self.link["pid"] in self.pages and not self.hidden(self.link["pid"]), "页面已移除", 410)
            if self.link["general"] and self.link["records"]:
                self._source_records(self.link["pid"])
        else:
            for pid, subject, role in db.execute("SELECT pid,subject,role FROM acl"):
                if subject == u.id or subject in self.spaces or subject == "members" and u.member:
                    self.grants[pid].append(role)
        self.roles = {}
        self.ai_restricted = (
            catalog.ai_restricted if catalog else {r[0] for r in db.execute("SELECT pid FROM ai_private")}
        )

    def _source_records(self, pid):
        """Constrain the ordinary page URL to its direct sources and indexed rows."""
        from .workspace import raw

        self.general_pages = {pid}
        self.general_dbs = set()
        for block in raw(self.db, "pages", pid)["blocks"]:
            did = block.get("db")
            if (
                block["type"] != "database"
                or block.get("linked")
                or did not in self.dbs
                or self.dbs[did]["page"] != pid
                or did in self.general_dbs
            ):
                continue
            self.general_dbs.add(did)
            table = raw(self.db, "dbs", did)
            templates = set(table.get("templates", ()))
            self.general_pages.update(
                row for row in table["order"]
                if row not in templates and row in self.pages and self.pages[row]["dbid"] == did
            )

    def ai_ok(self, pid):
        if not self.role(pid) or self.u.public or self.hidden(pid):
            return False
        if self.ai_restricted:
            while pid in self.pages:
                if pid in self.ai_restricted:
                    return False
                pid = self.pages[pid]["parent"]
        return True

    def hidden(self, pid):
        seen = set()
        while pid and pid in self.pages:
            r = self.pages[pid]
            if pid in seen or r["trash"]:
                return True
            seen.add(pid)
            pid = r["parent"]
        return False

    def role(self, pid, depth=0):
        if self.general_pages is not None and pid not in self.general_pages:
            return 0
        if not pid or pid not in self.pages or depth > 140:
            return 0
        if pid in self.roles:
            return self.roles[pid]
        r = self.pages[pid]
        self.roles[pid] = 0
        parent, dbid = r["parent"], r["dbid"]
        if self.link:
            link = self.link
            if r["trash"]:
                return 0
            if pid == link["pid"]:
                role = link["role"]
            elif r["inherit"] and (link["records"] if dbid else link["children"]):
                role = self.role(parent, depth + 1)
            else:
                role = 0
        elif r["owner"] == self.u.id and self.u.member:
            role = FULL
        else:
            inherited = self.role(parent, depth + 1) if parent and r["inherit"] else 0
            if not parent and r["space"]:
                inherited = self.spaces.get(r["space"], 0)
            role = max(inherited, max(self.grants.get(pid, []), default=0))
            if not self.u.member:
                role = min(EDIT, role)
        if dbid and role < FULL:
            rules = self.rules.get(dbid, {})
            if field := rules.get("person"):
                if pid not in self.assignments and field == "@creator":
                    row = self.db.execute("SELECT user FROM creators WHERE pid=?", (pid,)).fetchone()
                    self.assignments[pid] = [row[0] if row else r["owner"]]
                if pid not in self.assignments:
                    props = load(
                        self.db.execute("SELECT data FROM pages WHERE id=?", (pid,)).fetchone()[0]
                    ).get("props", {})
                    self.assignments[pid] = props.get(field) or []
                if self.u.id in self.assignments[pid] and not self.link and (field != "@creator" or role):
                    role = max(role, rules.get("assigned", CONTENT))
                elif rules.get("onlyAssigned") and not self.grants.get(pid):
                    role = 0
        if role and role != FULL and (r["trash"] or parent and self.hidden(parent)):
            role = 0
        self.roles[pid] = role
        return role

    def column(self, dbid, col):
        db = self.dbs.get(dbid)
        if not db:
            return FULL
        if self.role(db["page"]) == FULL:
            return FULL
        settings = self.rules.get(dbid, {})
        rule = settings.get("columns", {}).get(col, {})
        cap = VIEW if col == settings.get("person") else EDIT
        ids = [self.u.id, *self.spaces]
        return min(cap, max([rule.get("default", EDIT)] + [rule.get("grants", {}).get(i, 0) for i in ids]))

    def db_role(self, did):
        if self.general_dbs is not None and did not in self.general_dbs:
            return 0
        r = self.dbs.get(did)
        if not r:
            return 0
        if self.link and (not self.link["records"] or self.hidden(r["page"])):
            return 0
        return self.role(r["page"])

    def can_write(self, pid):
        return self.role(pid) >= (CONTENT if self.pages.get(pid) and self.pages[pid]["dbid"] else EDIT)

    def can_upload(self):
        return (not self.link or self.link["uploads"]) and (
            self.u.member or any(self.can_write(pid) for pid in self.pages)
        )

    @cached_property
    def outgoing(self):
        if not self.u.member:
            return set()
        return {row[0] for row in self.db.execute(
            """SELECT DISTINCT a.pid FROM acl a JOIN pages p ON a.pid=p.id
               WHERE p.owner=? AND a.subject!=p.owner AND a.role>0 AND (
                   a.subject='members'
                   OR EXISTS (SELECT 1 FROM users u WHERE u.id=a.subject AND u.disabled=0 AND u.kind!='anonymous')
                   OR EXISTS (SELECT 1 FROM spaces s WHERE s.id=a.subject)
               )""", (self.u.id,)
        )}

    @cached_property
    def published(self):
        if not self.u.member:
            return {}
        return dict(self.db.execute(
            """SELECT l.pid,MAX(l.expires) FROM access_links l JOIN pages p ON p.id=l.pid
               WHERE p.owner=? AND l.expires>? GROUP BY l.pid""", (self.u.id, now())
        ))

    def area(self, pid):
        # Team space membership takes precedence over direct grants or public
        # links along the inherited chain, while still surfacing shared children
        # inside private documents.
        shared = False
        seen = set()
        cur = pid
        while cur not in seen:
            seen.add(cur)
            row = self.pages[cur]
            parent = row["parent"]
            if not parent and row["space"]:
                # The creator may retain page access after leaving. Leaving
                # does not move the page or revoke the team's access.
                return row["space"] if row["space"] in self.spaces else "shared"
            if cur in self.outgoing or cur in self.published:
                shared = True
            if not row["inherit"] or parent not in self.pages or not self.role(parent):
                if shared:
                    return "shared"
                return "mine" if row["owner"] == self.u.id else "shared"
            cur = parent
        return "shared" if shared else "mine"
