import pytest
from conftest import ORIGIN, PW, connect, post
from native import app_for
from team.maintenance import copy_site

from lab.fake_provider import Fake
from native import Site
from team.core import Problem


def test_team_backup_is_independent_and_revokes_capabilities(server, tmp_path):
    app, c, site = server
    site.mock = Fake()
    a = post(c, "sync")
    pid = a["doc"]["home"]
    post(c, "invite", kind="member")
    post(c, "api-create", name="test", write=True)
    post(c, "link", page=pid, role=4)
    preview = post(c, "public-preview", page=pid, role=1)
    post(c, "web-link", page=pid, role=1, scopeHash=preview["scopeHash"])
    resp = c.post(
        "/api/ai",
        json=dict(action="provider", base="https://studio.example/v1", secret="demo-writing", name="demo"),
    )
    assert resp.status_code == 200
    with site.db(True) as db:
        uid = db.execute("SELECT id FROM users LIMIT 1").fetchone()[0]
        db.execute("INSERT INTO chats(id,user,data) VALUES ('chat',?,?)", (uid, site.seal([])))
        db.execute("INSERT INTO plans(id,user) VALUES ('pending',?)", (uid,))
        db.execute("INSERT INTO ai_chat_offers(plan) VALUES ('pending')")
        db.execute("INSERT INTO ai_chat_consent VALUES (?, 'chat', 'v1')", (uid,))
        db.execute("INSERT INTO ai_page_consent VALUES (?, 'chat', ?, 1, 'private')", (uid, pid))
        assert not db.execute("PRAGMA foreign_key_check").fetchall()
    out = tmp_path / "backup"
    restored = tmp_path / "restored"
    assert copy_site(site.root, out)["vault_required"]
    assert not (out / "vault.key").exists()
    with pytest.raises(Problem):
        Site(out, origin=ORIGIN)
    with pytest.raises(Problem):
        copy_site(out, restored, restore=True)
    assert not restored.exists()
    copy_site(out, restored, restore=True, vault=site.keyfile)
    import sqlite3
    import subprocess
    from contextlib import closing
    from native import EXE

    for root in (out, restored):
        with closing(sqlite3.connect(root / "team.sqlite3")) as copy:
            assert not copy.execute("PRAGMA foreign_key_check").fetchall()
            for table in ("plans", "ai_chat_offers", "ai_chat_consent", "ai_page_consent"):
                assert not copy.execute("SELECT 1 FROM " + table).fetchone()
            assert copy.execute("SELECT 1 FROM chats WHERE id='chat'").fetchone()
    subprocess.run([EXE, "--verify-copy", restored], timeout=20, check=True)
    restored_site = Site(restored, origin=ORIGIN)
    with restored_site.db() as db:
        for table in ["links", "web_links", "invites", "sessions", "apikeys"]:
            assert not db.execute("SELECT 1 FROM " + table).fetchone()
        assert (
            restored_site.open(db.execute("SELECT secret FROM providers").fetchone()[0]) == "demo-writing"
        )
    with connect(app_for(restored_site)) as test:
        post(test, "login", username="owner", password=PW)
        assert post(test, "sync")["doc"] == a["doc"]
    sharing = post(c, "sharing", page=pid)
    assert sharing["public"] and sharing["general"]
    assert post(c, "members")["invites"]


def test_compatibility_worker_cannot_persist_note_or_issue_approval(tmp_path):
    import sqlite3
    from team.worker import Presence

    site = Site(tmp_path / "worker", origin=ORIGIN, lab=True)
    site.live = Presence(site, tmp_path / "unused")
    with site.db(True) as db:
        # These statements match no rows. SQLite checks the write capability
        # during preparation, before a real change can be attempted.
        for statement in (
            "DELETE FROM pages WHERE 0", "DELETE FROM versions WHERE 0",
            "DELETE FROM dbs WHERE 0", "DELETE FROM acl WHERE 0",
            "DELETE FROM links WHERE 0", "DELETE FROM web_links WHERE 0",
            "DELETE FROM receipts WHERE 0", "DELETE FROM sessions WHERE 0",
            "UPDATE plans SET id=id WHERE 0", "UPDATE ai_undo SET id=id WHERE 0",
            "INSERT INTO ai_page_consent SELECT * FROM ai_page_consent WHERE 0",
        ):
            with pytest.raises(sqlite3.DatabaseError, match="not authorized"):
                db.execute(statement)
        db.execute("SELECT id FROM pages")
        db.execute("UPDATE chats SET name=name WHERE 0")


def test_legacy_tool_receipt_stays_bound_to_its_activity(server):
    from conftest import request
    from test_tool_policy import connect as pat

    app, browser, site = server
    pid = post(browser, "sync")["doc"]["home"]
    tool = pat(app, browser, ("read", "update"), pages=[pid])
    key = tool("append_markdown", page_id=pid, markdown="old activity")["activityId"]
    with site.db(True) as db:
        payload = site.open(db.execute("SELECT data FROM ai_undo WHERE id=?", (key,)).fetchone()[0])
        assert payload.pop("source") == "mcp"
        db.execute("UPDATE ai_undo SET data=? WHERE id=?", (site.seal(payload), key))
    request(browser, "undo", 409, id=key)
    assert post(browser, "mcp-review", id=key, decision="undo")["status"] == "undone"
    assert "old activity" not in tool("get_page", page_id=pid)["markdown"]


def test_backup_includes_child_attachments_and_uses_each_workspaces_key(server, tmp_path):
    import shutil

    _, owner, site = server
    child = post(owner, "workspace-create", name="Research")
    wid = child["id"]
    prefix = "/w/" + wid
    state = post(owner, "sync", path=prefix)
    post(owner, "link", path=prefix, page=state["doc"]["home"], role=1)
    data = b"file in separate workspace"
    response = owner.post(prefix + "/api/assets", content=data, headers={"Content-Type": "text/plain"})
    assert response.status_code == 200
    asset = response.json()["id"]
    backup = tmp_path / "backup"
    summary = copy_site(site.root, backup)
    assert summary["workspaces"] == 2 and summary["files"] == 1
    assert not list(backup.rglob("vault.key"))
    vault = tmp_path / "keys"
    location = vault / "workspaces" / wid
    location.mkdir(parents=True)
    with pytest.raises(Problem):
        copy_site(backup, tmp_path / "bad", restore=True, vault=vault)
    assert not (tmp_path / "bad").exists()
    shutil.copyfile(site.root / "workspaces" / wid / "vault.key", location / "vault.key")
    if site.keyfile.exists():
        shutil.copyfile(site.keyfile, vault / "vault.key")
    restored = tmp_path / "restored"
    copy_site(backup, restored, restore=True, vault=vault)
    import subprocess
    from native import EXE

    check = subprocess.run([EXE, "--verify-copy", restored], timeout=20, capture_output=True, check=True)
    assert b"verified 2 workspaces" in check.stdout
    assert (restored / "workspaces" / wid / "vault.key").read_bytes() == (location / "vault.key").read_bytes()
    with connect(app_for(Site(restored, origin=ORIGIN))) as other:
        post(other, "login", username="owner", password=PW)
        assert post(other, "sync", path=prefix)["doc"] == state["doc"]
    files = backup / "workspaces" / wid / "files"
    stored = next(files.glob("*/*" + asset + "*"))
    stored.write_bytes(b"wrong data")
    with pytest.raises(ValueError):
        copy_site(backup, tmp_path / "corrupt", restore=True, vault=vault)
    assert not (tmp_path / "corrupt").exists()


def test_worker_exposes_only_expected_routes_in_existing_workspaces(server, tmp_path):
    from team.worker import worker_app

    _, _, site = server
    app = worker_app(site, tmp_path / "unused.sock")
    assert {route.path for route in app.routes} == {
        prefix + "/api/" + action
        for prefix in ("", "/w/{ws}") for action in ("ai", "extract", "transcribe", "calendar")
    }
    assert all(route.methods == {"POST"} for route in app.routes)


def test_service_refuses_partial_workspaces(tmp_path):
    import subprocess
    from native import EXE, ROOT

    data = tmp_path / "incomplete"
    data.mkdir()
    (data / "vault.key").write_bytes(b"synthetic key")
    result = subprocess.run([EXE, "--root", ROOT, "--data", data], timeout=10)
    assert result.returncode != 0 and set(data.iterdir()) == {data / "vault.key"}
