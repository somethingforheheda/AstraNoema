"""Exercise primary-account administration on disposable databases and indexes."""

from dataclasses import replace
from pathlib import Path

import pytest

from team import site_admin
from team.core import Actor, Problem, Site, now, uid

SCHEMA = (Path(__file__).resolve().parents[2] / "rust/boundless-team/src/site_registry.sql").read_text()
FREE = {"storageBytes": 0, "fileBytes": 0, "workspaceLimit": 0}
DEFAULT = {"storageBytes": 500 << 20, "fileBytes": 100 << 20, "workspaceLimit": 3}
MAXIMUM = {"storageBytes": 1 << 50, "fileBytes": 1 << 50, "workspaceLimit": 100_000}


def _session(db, user):
    sid = uid()
    db.execute(
        "INSERT INTO sessions(sid,user,expires,issued) VALUES(?,?,?,?)", (sid, user, now() + 60_000, now())
    )
    return sid


@pytest.fixture
def primary(tmp_path):
    site = Site(tmp_path / "primary", origin="http://testserver", lab=True)
    with site.db(write=True) as db:
        db.executescript(
            SCHEMA
            + """
            BEGIN IMMEDIATE;
            INSERT INTO users(id,username,name,kind,created,disabled) VALUES
                ('root','owner','Owner','owner',10,0), ('co','co','Co','owner',11,0),
                ('staff','staff','Staff','admin',12,0), ('old','old','Existing','member',13,1),
                ('invited','alias','Alias','member',14,0), ('anon','visitor','Anonymous','anonymous',15,0);
            INSERT INTO site_accounts(user_id,username,name,salt,verifier,scheme,home_workspace,created) VALUES
                ('invited','registered','一号用户',randomblob(16),randomblob(32),'test','first',30),
                ('fresh','new_user','二号用户',randomblob(16),randomblob(32),'test','second',40),
                ('old','old','Existing',randomblob(16),randomblob(32),'test','',13);
            INSERT INTO pages(id,data) VALUES ('private','private-body');
            INSERT INTO acl(pid,subject,role) VALUES ('private','invited',2),('private','old',3);
            INSERT INTO membership(space,user,role) VALUES ('original','old',4);
        """
        )
        actor = Actor("root", "Owner", "owner", _session(db, "root"))
    return site, actor


def run(primary, action="admin-overview", **data):
    site, actor = primary
    with site.db(write=action != "admin-overview") as db:
        return site_admin.handle(site, db, actor, dict(action=action, **data))


def _store(site, size):
    with site.store.connect() as index:
        index.execute("INSERT INTO assets VALUES(?, 'file', 0, ?, 'private-name')", (uid(), size))


def test_global_counts_page_filter_usage_and_private_content(primary):
    site, _ = primary
    _store(site, 101)
    for wid, owner, size in [("first", "invited", 17), ("extra", "invited", 27), ("legacy", "secondary", 9)]:
        child = Site(site.root / "workspaces" / wid, origin=site.origin, lab=True)
        _store(child, size)
        with site.db(write=True) as db:
            db.execute(
                "INSERT INTO workspaces(id,owner,name,created) VALUES(?,?,'private-space',1)", (wid, owner)
            )
        if wid == "first":
            parts = child.store.parts / "invited"
            parts.mkdir(parents=True)
            (parts / ("a" * 64 + ".part")).write_bytes(b"partial")
    result = run(primary)
    assert result["stats"] == {
        "users": 6,
        "active": 6,
        "banned": 0,
        "workspaces": 4,
        "usedBytes": 154,
        "partialBytes": 7,
    }
    assert result["registration"] == "invite" and result["defaults"] == DEFAULT
    assert result["total"] == 6 and result["offset"] == 0 and result["limit"] == 25
    assert "private-" not in str(result) and "secondary" not in str(result) and "anon" not in str(result)
    rows = {row["id"]: row for row in result["users"]}
    assert set(rows) == {"root", "staff", "co", "old", "fresh", "invited"}
    assert rows["root"]["siteAdmin"] and rows["root"]["usedBytes"] == 101
    assert rows["root"]["workspaces"] == 1 and rows["co"]["workspaces"] == 0
    assert rows["old"]["quota"] == rows["root"]["quota"] == FREE
    assert rows["invited"] == {
        "id": "invited",
        "name": "一号用户",
        "username": "registered",
        "created": 30,
        "registered": True,
        "siteAdmin": False,
        "banned": False,
        "quota": DEFAULT,
        "customQuota": False,
        "workspaces": 2,
        "usedBytes": 44,
        "partialBytes": 7,
    }
    page = run(primary, query="用户", offset=1, limit=1)
    assert page["total"] == 2 and page["stats"] == result["stats"] and page["users"] == [rows["invited"]]
    assert run(primary, query="  REGISTERED  ")["users"] == page["users"]
    assert run(primary, query="_")["users"] == [rows["fresh"]]
    assert run(primary, query="%")["total"] == 0
    assert run(primary, offset=10)["users"] == []


def test_policy_overrides_and_restore_default(primary):
    for mode in ("open", "closed", "invite"):
        assert run(primary, "admin-settings", registration=mode) == {"ok": True}
        assert run(primary)["registration"] == mode
    run(primary, "admin-settings", defaults=MAXIMUM)
    run(primary, "admin-quota", user="fresh", quota=FREE)
    run(primary, "admin-quota", user="root", quota=DEFAULT)
    rows = {row["id"]: row for row in run(primary)["users"]}
    assert rows["invited"]["quota"] == MAXIMUM
    assert rows["root"]["quota"] == DEFAULT and rows["root"]["customQuota"]
    assert rows["fresh"]["quota"] == FREE and rows["fresh"]["customQuota"]
    assert rows["old"]["quota"] == FREE and not rows["old"]["customQuota"]
    for user, expected in [("fresh", MAXIMUM), ("root", FREE)]:
        run(primary, "admin-quota", user=user, quota=None)
        row = next(u for u in run(primary)["users"] if u["id"] == user)
        assert not row["customQuota"] and row["quota"] == expected
    run(primary, "admin-settings", defaults=FREE, registration="open")
    after = run(primary)
    assert after["defaults"] == FREE and after["registration"] == "open"


def test_reject_invalid_updates_before_any_mutation(primary):
    before = run(primary)
    for action, data in (
        ("admin-settings", {}),
        ("admin-settings", {"registration": "unknown"}),
        ("admin-settings", {"registration": "open", "defaults": {**DEFAULT, "fileBytes": 1.5}}),
        ("admin-settings", {"defaults": {**MAXIMUM, "storageBytes": (1 << 50) + 1}}),
        ("admin-settings", {"defaults": {**MAXIMUM, "workspaceLimit": 100_001}}),
        ("admin-quota", {"user": "old", "quota": {**DEFAULT, "workspaceLimit": True}}),
        ("admin-quota", {"user": "old", "quota": {**DEFAULT, "storageBytes": -1}}),
        ("admin-quota", {"user": "old"}),
        ("admin-quota", {"user": "old", "quota": {"storageBytes": 0}}),
        ("admin-ban", {"user": "old", "banned": 1}),
        ("admin-overview", {"offset": -1}),
        ("admin-overview", {"limit": 0}),
        ("admin-overview", {"limit": 101}),
        ("admin-overview", {"query": "q" * 129}),
        ("admin-overview", {"actor": "root"}),
    ):
        with pytest.raises(Problem) as exc:
            run(primary, action, **data)
        assert exc.value.status == 422
    assert run(primary) == before


def test_only_current_primary_browser_owner_can_administer(primary):
    site, owner = primary
    with site.db(write=True) as db:
        staff = Actor("staff", "Staff", "owner", _session(db, "staff"))
        anon = Actor("anon", "Visitor", "anonymous", _session(db, "anon"))
    for actor in (
        staff,
        anon,
        replace(owner, sid=staff.sid),
        replace(owner, sid=""),
        replace(owner, kind="admin"),
        replace(owner, share="public"),
    ):
        with pytest.raises(Problem) as exc:
            run((site, actor), "admin-settings", registration="open")
        assert exc.value.status == 403
    child = Site(site.root / "workspaces" / "sub", origin=site.origin, lab=True)
    child.workspace_id = "sub"
    child.primary = site
    with child.db() as db, pytest.raises(Problem) as exc:
        site_admin.handle(site, db, owner, {"action": "admin-overview"})
    assert exc.value.status == 403
    with pytest.raises(Problem) as exc:
        run((child, owner))
    assert exc.value.status == 403
    with site.db(write=True) as db:
        db.execute("UPDATE users SET disabled=1 WHERE id='root'")
    with pytest.raises(Problem) as exc:
        run(primary)
    assert exc.value.status == 403
    with site.db(write=True) as db:
        db.execute("UPDATE users SET disabled=0 WHERE id='root'")
        db.execute("UPDATE sessions SET expires=? WHERE user='root'", (now(),))
    with pytest.raises(Problem) as exc:
        run(primary)
    assert exc.value.status == 403


@pytest.mark.parametrize("target", ["old", "invited", "fresh"])
def test_ban_revokes_sessions_connections_and_keys_preserves_membership(primary, target):
    site, _ = primary
    for forbidden, code in [("root", 403), ("co", 403), ("anon", 404), ("missing", 404)]:
        with pytest.raises(Problem) as exc:
            run(primary, "admin-ban", user=forbidden, banned=True)
        assert exc.value.status == code
    with site.db(write=True) as db:
        for user in [target, "staff"]:
            _session(db, user)
            db.execute("INSERT INTO apikeys(hash,user) VALUES(?,?)", (uid(), user))
            db.execute(
                "INSERT INTO mcp_grants(id,user,name,client,grant_json,created) VALUES(?,?,'n','c','{}',1)",
                (uid(), user),
            )
            db.execute(
                "INSERT INTO oauth_codes(hash,client,redirect,user,connection,resource,challenge,expires) "
                "VALUES(?,'c','r',?,?,'r','c',?)",
                (uid(), user, uid(), now() + 60_000),
            )
            db.execute(
                "INSERT INTO oauth_tokens(access,refresh,user,client,connection,resource,expires,deadline) "
                "VALUES(?,?,?,'c',?,'r',?,?)",
                (uid(), uid(), user, uid(), now() + 60_000, now() + 90_000),
            )
    for banned in [True, False]:
        assert run(primary, "admin-ban", user=target, banned=banned) == {"ok": True}
        result = run(primary)
        assert result["stats"]["banned"] == int(banned)
        assert result["stats"]["active"] == 6 - int(banned)
        assert next(row for row in result["users"] if row["id"] == target)["banned"] is banned
        with site.db() as db:
            for table in ("sessions", "apikeys", "oauth_tokens", "oauth_codes", "mcp_grants"):
                assert not db.execute(f"SELECT 1 FROM {table} WHERE user=?", (target,)).fetchone()
                assert db.execute(f"SELECT 1 FROM {table} WHERE user='staff'").fetchone()
            flag = db.execute("SELECT disabled FROM site_accounts WHERE user_id=?", (target,)).fetchone()[0]
            assert flag == int(banned and target != "old")
            assert db.execute("SELECT 1 FROM site_session_floors WHERE user_id=?", (target,)).fetchone()
            assert db.execute("SELECT disabled FROM users WHERE id='old'").fetchone()[0] == 1
            assert db.execute("SELECT COUNT(*) FROM acl").fetchone()[0] == 2
            assert db.execute("SELECT COUNT(*) FROM membership").fetchone()[0] == 1


def test_missing_singleton_does_not_report_saved(primary):
    site, _ = primary
    with site.db(write=True) as db:
        db.execute("DELETE FROM site_settings")
    with pytest.raises(Problem) as exc:
        run(primary, "admin-settings", registration="open")
    assert exc.value.status == 503
