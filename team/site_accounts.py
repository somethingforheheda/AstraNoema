"""Public signup and site administration. Only server-side identities can join."""

from . import site_admin, site_registry as registry, site_verification, storage_audit
from .access import accept_site_user, credentials, eligible, identify, issue, username, verify
from .core import Actor, dump, ident, need, now, text, uid
from .workspaces import portable_preferences


def require_open(db, token):
    need(registry.registration(db) == "open" and not eligible(db)
         and not db.execute("SELECT 1 FROM meta WHERE k='claim' AND v!=''").fetchone(), "此站点未开放自主注册")
    need(not registry.identity(db, token), "请先退出当前账号", 409)


def signup(primary, m, token, peer, device):
    with primary.db(True) as db:
        require_open(db, token)
        valid = site_verification.consume(db, peer, m.get("challengeId"), m.get("answer"))
    # A failed attempt and the consumed question must survive the error response.
    need(valid, "验证答案不正确或已过期，请换一题重试", 422)
    login = username(m.get("username"))
    name = text(m.get("name") or login.split("@", 1)[0][:36], 36).strip()
    need(name and not any(c in name for c in "\n\r@"), "显示名称不可包含 @ 或换行", 400)
    key = credentials(m.get("password"))
    owner = Actor(uid(), name, "owner")
    creator = dict(username=login, prefs="{}", salt=None, verifier=None, scheme=None)
    title = "个人工作空间"
    with primary.manager.pending_home() as (wid, folder):
        with primary.db(True) as db:
            require_open(db, token)
            need(not db.execute(
                "SELECT 1 FROM site_accounts WHERE username=?1 UNION ALL SELECT 1 FROM users WHERE username=?1",
                (login,),
            ).fetchone(), "账号已存在", 409)
            db.execute(
                "INSERT INTO site_accounts(user_id,username,name,salt,verifier,scheme,home_workspace,created)"
                " VALUES(?,?,?,?,?,?,?,?)", (owner.id, login, name, *key, wid, now()),
            )
            primary.manager.initialize_home(folder, owner, creator, title)
            primary.manager.publish_home(db, wid, owner, title)
            session = issue(db, owner.id, device, bool(m.get("remember")))
    return dict(ok=True, redirect=f"/w/{wid}/"), session


def login(site, m, device, row):
    verify(row, m.get("password"))
    with site.primary.db(True) as db:
        registry.enabled(db, row["user_id"])
        current = db.execute(
            "SELECT home_workspace FROM site_accounts WHERE user_id=? AND verifier=? AND disabled=0",
            (row["user_id"], row["verifier"]),
        ).fetchone()
        need(current)
        session = issue(db, row["user_id"], device, bool(m.get("remember")))
    result = dict(ok=True)
    if site is site.primary:
        result["redirect"] = f"/w/{current[0]}/"
    return result, session


def change_password(primary, m, token, device, actor, row):
    verify(row, m.get("old"))
    key = credentials(m.get("password"))
    with primary.db(True) as db:
        principal = registry.identity(db, token)
        need(principal and principal["id"] == actor.id and principal["sid"] == actor.sid)
        need(db.execute(
            "UPDATE site_accounts SET salt=?,verifier=?,scheme=? WHERE user_id=? AND verifier=? AND disabled=0",
            (*key, actor.id, row["verifier"]),
        ).rowcount == 1)
        db.execute("DELETE FROM sessions WHERE user=?", (actor.id,))
        return issue(db, actor.id, device)


def join(primary, m, token, actor_id):
    wid = m.get("workspace")
    need(wid == "" or ident(wid), "请选择工作空间", 400)
    code = text(m.get("invite"), 90)
    with primary.db() as db:
        home = registry.assert_actor(db, token, actor_id)["home"] or ""
    target = primary.manager.resolve(wid)
    # Resolve the authenticated account's home before entering the enrollment transaction.
    with primary.manager.resolve(home).db() as db:
        row = db.execute("SELECT prefs FROM users WHERE id=?", (actor_id,)).fetchone()
        profile = portable_preferences(row[0]) if row else {}
        photo = db.execute("SELECT version,png FROM portrait_images WHERE user=?", (actor_id,)).fetchone()

    def accept(db, main):
        u = registry.assert_actor(main, token, actor_id)
        result = accept_site_user(db, u["id"], u["username"], u["name"], code)
        if result["created"]:
            db.execute("UPDATE users SET prefs=? WHERE id=?", (dump(profile), actor_id))
            if photo:
                db.execute("INSERT OR REPLACE INTO portrait_images(user,version,png) VALUES(?,?,?)",
                           (actor_id, photo["version"], photo["png"]))
        if wid:
            registry.index(main, u["id"], wid)
        redirect = f"/w/{wid}/" if wid else "/"
        if ident(result["page"]):
            redirect += "#/" + result["page"]
        return dict(ok=True, redirect=redirect)

    # Consistent workspace -> registry ordering. The registry index is a
    # routing hint. Authorization always rechecks the workspace membership.
    with target.db(True) as child:
        if not wid:
            return accept(child, child)
        with primary.db(True) as db:
            return accept(child, db)


def api(primary, m, token, peer, device, actor_id):
    action = m.get("action")
    if action == "challenge":
        with primary.db(True) as db:
            require_open(db, token)
            return site_verification.challenge(db, peer), None
    if action == "register":
        return signup(primary, m, token, peer, device)
    if action == "accept":
        return join(primary, m, token, actor_id), None
    if action == "storage-audit":
        with primary.db() as db:
            principal = registry.assert_actor(db, token, actor_id)
            need(set(m) == {"action"}, "站点请求无效", 422)
            return storage_audit.audit_storage(primary, db, principal["id"]), None
    read = action in ("admin-overview", "admin-storage-audit")
    need(read or action in ("admin-settings", "admin-quota", "admin-ban"), "数据格式不正确", 400)
    with primary.db(not read) as db:
        principal = registry.identity(db, token)
        need(principal, "请重新登录", 401)
        need(not actor_id or actor_id == principal["id"], "登录账号已切换，请重新加载", 401)
        need(principal["siteAdmin"])
        actor = identify(db, token)
        need(actor_id == actor.id and actor.kind == "owner")
        return site_admin.handle(primary, db, actor, m), None
