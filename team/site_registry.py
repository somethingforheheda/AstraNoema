"""Site identities authorize a login. Page access always uses local membership."""

from . import site_verification
from .access import identify, identify_federated
from .core import Actor, Problem, digest, ident, need, now

# Keep the Python-only installation independent of the Rust source tree.
# test_site_accounts verifies byte equality with the native migration.
SCHEMA = """
-- Site identities are separate from workspace members. A private workspace has
-- its own users and document database. Only explicit invitations create other memberships.
CREATE TABLE IF NOT EXISTS site_settings (
    id INTEGER PRIMARY KEY CHECK(id=1),
    registration TEXT NOT NULL DEFAULT 'invite' CHECK(registration IN ('closed','invite','open')),
    storage_bytes INTEGER NOT NULL DEFAULT 524288000,
    file_bytes INTEGER NOT NULL DEFAULT 104857600,
    workspace_limit INTEGER NOT NULL DEFAULT 3);
INSERT OR IGNORE INTO site_settings(id) VALUES(1);
CREATE TABLE IF NOT EXISTS site_accounts (
    user_id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    salt BLOB NOT NULL, verifier BLOB NOT NULL, scheme TEXT NOT NULL,
    home_workspace TEXT NOT NULL, created INTEGER NOT NULL, disabled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS site_bans (user_id TEXT PRIMARY KEY, stamp INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS site_quotas (
    user_id TEXT PRIMARY KEY, storage_bytes INTEGER NOT NULL, file_bytes INTEGER NOT NULL,
    workspace_limit INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS site_memberships (
    user_id TEXT NOT NULL, workspace TEXT NOT NULL, PRIMARY KEY(user_id,workspace));
CREATE INDEX IF NOT EXISTS site_memberships_workspace ON site_memberships(workspace);
CREATE INDEX IF NOT EXISTS workspaces_owner ON workspaces(owner);
CREATE INDEX IF NOT EXISTS site_accounts_registered ON site_accounts(created,user_id);
CREATE INDEX IF NOT EXISTS site_sessions_expire ON sessions(expires);

-- The ban survives workspace-local cookies. Unblocking never restores an old session.
CREATE TABLE IF NOT EXISTS site_session_floors (user_id TEXT PRIMARY KEY, stamp INTEGER NOT NULL);
CREATE TRIGGER IF NOT EXISTS site_ban_sessions AFTER INSERT ON site_bans BEGIN
    INSERT INTO site_session_floors(user_id,stamp) VALUES(NEW.user_id,NEW.stamp)
    ON CONFLICT(user_id) DO UPDATE SET stamp=MAX(stamp,excluded.stamp);
END;
-- Pre-registry workspaces may have independently invited members. Recheck them
-- for legacy identities only. Newly created spaces always have an owner index.
CREATE TABLE IF NOT EXISTS site_legacy_workspaces (workspace TEXT PRIMARY KEY);
INSERT OR IGNORE INTO site_legacy_workspaces(workspace)
    SELECT w.id FROM workspaces w WHERE NOT EXISTS
    (SELECT 1 FROM site_memberships m WHERE m.workspace=w.id AND m.user_id=w.owner);
"""

VISIBLE = """SELECT id,name,icon FROM workspaces WHERE id IN (
        SELECT workspace FROM site_memberships WHERE user_id=?1
        UNION SELECT id FROM workspaces WHERE owner=?1
        UNION SELECT workspace FROM site_legacy_workspaces
            WHERE NOT EXISTS (SELECT 1 FROM site_accounts WHERE user_id=?1)
        UNION SELECT ?2) ORDER BY created,id"""
LIMITS = """SELECT COALESCE((SELECT workspace_limit FROM site_quotas WHERE user_id=?1),
          (SELECT workspace_limit FROM site_settings WHERE id=1 AND EXISTS
            (SELECT 1 FROM site_accounts WHERE user_id=?1)),0),
        (SELECT COUNT(*) FROM workspaces WHERE owner=?1) +
        EXISTS(SELECT 1 FROM users WHERE id=?1 AND rowid=
            (SELECT rowid FROM users WHERE kind='owner' ORDER BY rowid LIMIT 1))"""


def initialize(primary):
    with primary.db() as db:
        db.executescript(SCHEMA + site_verification.SCHEMA)


def registration(db):
    return db.execute("SELECT registration FROM site_settings WHERE id=1").fetchone()[0]


def enabled(db, user):
    need(not db.execute(
        "SELECT 1 FROM site_bans WHERE user_id=?1 UNION ALL "
        "SELECT 1 FROM site_accounts WHERE user_id=?1 AND disabled!=0", (user,)
    ).fetchone(), "账号不可用", 401)


def identity(db, token):
    return identity_by_sid(db, digest(token)) if token else None


def identity_by_sid(db, sid):
    return db.execute(
        """SELECT s.user AS id,s.sid,COALESCE(a.username,u.username) AS username,
           COALESCE(a.name,u.name) AS name,a.home_workspace AS home,
           u.kind='owner' AND u.disabled=0 AS siteAdmin
           FROM sessions s LEFT JOIN site_accounts a ON a.user_id=s.user
           LEFT JOIN users u ON u.id=s.user
           WHERE s.sid=? AND s.expires>? AND s.share=''
           AND (a.disabled=0 OR (a.user_id IS NULL AND u.disabled=0 AND u.kind!='anonymous'))
           AND NOT EXISTS(SELECT 1 FROM site_bans WHERE user_id=s.user)""",
        (sid, now()),
    ).fetchone()


def assert_actor(db, token, actor):
    u = identity(db, token)
    need(u, "请重新登录", 401)
    need(actor == u["id"], "登录账号已切换，请重新加载", 401)
    return u


def mode(primary, token, actor_id, result):
    with primary.db() as db:
        result["registration"] = registration(db)
        person = identity(db, token)
    if not person or (actor_id and actor_id != person["id"]):
        return
    result["siteActor"] = dict(id=person["id"], name=person["name"], username=person["username"])
    if person["siteAdmin"]:
        result["siteAdmin"] = True
    if ident(person["home"]):
        result["siteHome"] = "/w/" + person["home"] + "/"


def child_actor(site, db, root_token, local_token):
    with site.primary.db() as main:
        person = identity(main, root_token)
        if local_token and not (person and person["home"]):
            try:
                u = identify(db, local_token)
            except Problem as error:
                if error.status != 401:
                    raise
            else:
                enabled(main, u.id)
                cut = main.execute("SELECT stamp FROM site_session_floors WHERE user_id=?", (u.id,)).fetchone()
                if cut:
                    need(db.execute("SELECT 1 FROM sessions WHERE sid=? AND issued>?", (u.sid, cut[0])).fetchone(),
                         "请重新登录", 401)
                return u
    need(person, "请先登录", 401)
    return identify_federated(db, Actor(person["id"], person["name"], "member", person["sid"]))


def allow_join(db, login):
    need(registration(db) != "closed", "站点已关闭新账号注册，请使用已有账号接受邀请")
    need(not db.execute("SELECT 1 FROM site_accounts WHERE username=?", (login,)).fetchone(),
         "账号已存在，请使用已有账号登录并接受邀请", 409)


def index(db, account, wid):
    need(db.execute("SELECT 1 FROM workspaces WHERE id=?", (wid,)).fetchone())
    db.execute("INSERT OR IGNORE INTO site_memberships(user_id,workspace) VALUES(?,?)", (account, wid))


def allow_next(db, owner):
    enabled(db, owner)
    cap, used = db.execute(LIMITS, (owner,)).fetchone()
    need(not cap or used < cap, "已达到个人工作空间数量上限", 422)


def retire(db, account, wid):
    if db.execute("SELECT 1 FROM site_accounts WHERE user_id=? AND home_workspace=?", (account, wid)).fetchone():
        other = db.execute(
            "SELECT id FROM workspaces WHERE owner=? AND id!=? ORDER BY created,id LIMIT 1", (account, wid)
        ).fetchone()
        need(other, "请至少保留一个自己的个人工作空间", 409)
        db.execute("UPDATE site_accounts SET home_workspace=? WHERE user_id=?", (other[0], account))
    db.execute("DELETE FROM site_memberships WHERE workspace=?", (wid,))
    db.execute("DELETE FROM site_legacy_workspaces WHERE workspace=?", (wid,))
