"""Tests for multi-workspace lifecycle, isolation, federated auth, and public-links listing."""

from starlette.testclient import TestClient

from team.core import Site
from team.http import app_for


def _setup_owner(client, username="owner", name="Owner", password="password123456"):
    r = client.post(
        "/api/team",
        json={"action": "setup", "username": username, "name": name, "password": password},
        headers={"Origin": "http://testserver", "X-Boundless": "1"},
    )
    assert r.status_code == 200, r.text


def _api(client, action, body=None, prefix=""):
    payload = {"action": action, **(body or {})}
    return client.post(
        prefix + "/api/team",
        json=payload,
        headers={"Origin": "http://testserver", "X-Boundless": "1"},
    )


def test_product_name_is_a_display_default_and_never_renames_notes_or_child_workspaces(tmp_path):
    site = Site(tmp_path / "team", origin="http://testserver", lab=True)
    with TestClient(app_for(site), base_url="http://testserver") as owner:
        _setup_owner(owner)
        brand = "星念笔记 · AstraNoema"
        initial = _api(owner, "sync").json()
        pages = initial["doc"]["pages"]
        assert initial["doc"]["name"] == initial["workspace"]["name"] == brand
        assert any(p["title"] == "欢迎使用星念笔记" for p in pages.values())
        legacy = "无界笔记"
        child = _api(owner, "workspace-create", {"name": legacy}).json()
        prefix = f"/w/{child['id']}"
        aliases = ("墨页", legacy, "星念 · AstraNoema")
        for stored in (*aliases, "自己的无界笔记", "星念", "星念工作室"):
            assert _api(owner, "workspace-update", {"name": stored}).status_code == 200
            snap = _api(owner, "sync").json()
            expected = brand if stored in aliases else stored
            assert snap["doc"]["name"] == snap["workspace"]["name"] == expected
            assert snap["doc"]["pages"] == pages
            assert [w["name"] for w in snap["workspaces"]] == [expected, legacy]
            with site.db() as db:
                assert db.execute("SELECT v FROM meta WHERE k='name'").fetchone()[0] == stored
            child_snap = _api(owner, "sync", prefix=prefix).json()
            assert child_snap["doc"]["name"] == child_snap["workspace"]["name"] == legacy


def test_workspace_info_keeps_named_children_and_aliases_only_the_primary(server):
    from conftest import post

    app, owner, _ = server
    legacy = "星念 · AstraNoema"
    post(owner, "workspace-update", name=legacy)
    child = post(owner, "workspace-create", name=legacy)
    prefix = "/w/" + child["id"]
    named = post(owner, "sync", path=prefix)
    assert named["doc"]["name"] == named["workspace"]["name"] == legacy
    # The API at the site root uses the primary workspace.
    key = post(owner, "api-create", name="Synthetic reader", write=False)
    headers = {"Authorization": "Bearer " + key["token"], "X-Boundless": "1"}
    with TestClient(app, headers=headers) as reader:
        for stored, expected in ((legacy, "星念笔记 · AstraNoema"), ("星念", "星念")):
            post(owner, "workspace-update", name=stored)
            result = reader.post("/api/v1/tools/workspace_info", json={})
            assert result.status_code == 200
            assert result.json()["name"] == expected


def test_multi_workspace_create_isolate_rename_public_links_and_delete(tmp_path):
    site = Site(tmp_path / "team", origin="http://testserver", lab=True)
    app = app_for(site)
    owner = TestClient(app, base_url="http://testserver")
    _setup_owner(owner)

    # 1. Primary workspace sync returns workspace metadata & workspaces list
    snap = _api(owner, "sync").json()
    assert snap["workspace"]["isPrimary"] is True
    assert len(snap["workspaces"]) == 1
    assert snap["workspaces"][0]["current"] is True

    # 2. Create a new isolated workspace
    created = _api(owner, "workspace-create", {"name": "研发空间", "icon": "🚀"})
    assert created.status_code == 200, created.text
    ws = created.json()
    wid = ws["id"]
    prefix = f"/w/{wid}"
    assert ws["url"] == f"/w/{wid}/"

    # Trailing slash redirect works
    redir = owner.get(prefix, follow_redirects=False)
    assert redir.status_code == 302
    assert redir.headers["location"] == prefix + "/"

    # 3. Seamless federated access to child workspace using primary cookie
    mode = owner.get(prefix + "/mode.json")
    assert mode.status_code == 200
    assert mode.json()["actor"]["name"] == "Owner"

    child_snap = _api(owner, "sync", prefix=prefix).json()
    assert child_snap["doc"]["name"] == "研发空间"
    assert child_snap["workspace"]["id"] == wid
    assert child_snap["workspace"]["icon"] == "🚀"
    assert child_snap["workspace"]["isPrimary"] is False
    assert len(child_snap["workspaces"]) == 2
    assert [w["current"] for w in child_snap["workspaces"]] == [False, True]

    # 4. Data isolation: pages created in child workspace never appear in primary
    child_pid = next(iter(child_snap["doc"]["pages"]))
    primary_snap = _api(owner, "sync").json()
    assert child_pid not in primary_snap["doc"]["pages"]

    # 5. Security isolation: another primary member cannot access child workspace
    inv = _api(owner, "invite", {"kind": "member", "role": 4, "minutes": 60}).json()
    member = TestClient(app, base_url="http://testserver")
    r_join = member.post(
        "/api/team",
        json={"action": "join", "invite": inv["code"], "username": "alice", "name": "Alice", "password": "password123456"},
        headers={"Origin": "http://testserver", "X-Boundless": "1"},
    )
    assert r_join.status_code == 200
    denied = _api(member, "sync", prefix=prefix)
    assert denied.status_code == 401
    # Alice's workspace list only shows primary workspace
    alice_snap = _api(member, "sync").json()
    assert len(alice_snap["workspaces"]) == 1
    assert alice_snap["workspaces"][0]["isPrimary"] is True

    # 6. Public links inside child workspace & public-links overview endpoint
    prev = _api(owner, "public-preview", {"page": child_pid, "role": 1}, prefix=prefix).json()
    pub = _api(
        owner,
        "link",
        {"page": child_pid, "role": 1, "days": 7, "scopeHash": prev["scopeHash"]},
        prefix=prefix,
    )
    assert pub.status_code == 200, pub.text
    listed = _api(owner, "public-links", prefix=prefix).json()
    assert len(listed["links"]) == 1
    entry = listed["links"][0]
    assert entry["page"] == child_pid
    assert entry["live"] is True
    assert entry["canManage"] is True
    assert entry["code"]

    # Anonymous visitor can open child workspace public share link!
    guest = TestClient(app, base_url="http://testserver")
    share_prefix = f"{prefix}/s/{entry['code']}"
    page_res = guest.get(share_prefix + "/")
    assert page_res.status_code == 200
    guest_mode = guest.get(share_prefix + "/mode.json")
    assert guest_mode.status_code == 200
    assert guest_mode.json()["public"] is True

    # Primary public-links stays empty (isolated from child workspace)
    assert _api(owner, "public-links").json()["links"] == []

    # 7. Rename & icon update syncs back to primary workspace switcher
    upd = _api(owner, "workspace-update", {"name": "新研发空间", "icon": "🧪"}, prefix=prefix)
    assert upd.status_code == 200
    after_upd = _api(owner, "me").json()
    child_entry = [w for w in after_upd["workspaces"] if w["id"] == wid][0]
    assert child_entry["name"] == "新研发空间"
    assert child_entry["icon"] == "🧪"

    # 8. Delete safety: primary workspace cannot be deleted; wrong confirm name fails; exact name succeeds
    assert _api(owner, "workspace-delete", {"confirm": "星念笔记 · AstraNoema"}).status_code == 400
    assert _api(owner, "workspace-delete", {"confirm": "wrong"}, prefix=prefix).status_code == 422
    deleted = _api(owner, "workspace-delete", {"confirm": "新研发空间"}, prefix=prefix)
    assert deleted.status_code == 200
    assert deleted.json()["redirect"] == "/"
    assert _api(owner, "sync", prefix=prefix).status_code == 404
    assert len(_api(owner, "me").json()["workspaces"]) == 1


def test_cross_workspace_profile_and_notify_sync(server):
    app, owner, _ = server
    res = _api(owner, "workspace-create", {"name": "同步测试空间", "icon": "🔄"})
    assert res.status_code == 200, res.text
    wid = res.json()["id"]
    prefix = f"/w/{wid}"

    # Update display name & notify-prefs in primary -> reflected in child workspace
    assert _api(owner, "profile", {"name": "主空间新昵称"}).status_code == 200
    assert _api(owner, "notify-prefs", {"prefs": {"mentions": False, "agents": False}}).status_code == 200
    child_me = _api(owner, "me", prefix=prefix).json()
    assert child_me["user"]["name"] == "主空间新昵称"
    assert child_me["notifyPrefs"]["mentions"] is False
    assert child_me["notifyPrefs"]["agents"] is False

    # Update from child workspace -> reflected back in primary workspace
    assert _api(owner, "profile", {"name": "子空间回写昵称"}, prefix=prefix).status_code == 200
    assert _api(owner, "notify-prefs", {"prefs": {"mentions": True}}, prefix=prefix).status_code == 200
    primary_me = _api(owner, "me").json()
    assert primary_me["user"]["name"] == "子空间回写昵称"
    assert primary_me["notifyPrefs"]["mentions"] is True
    assert primary_me["notifyPrefs"]["agents"] is False


def test_purge_trashed_database_with_teammate_rows(server):
    from conftest import add, commit, post

    app, owner, _ = server
    teammate = add(app, owner, "row-author")
    teammate_id = post(teammate, "sync")["user"]["id"]

    state = post(owner, "sync")
    host_id = state["doc"]["home"]
    host = state["doc"]["pages"][host_id]
    db_id = "db00112233445566"
    blk_id = "blk0011223344556"
    db_block = dict(
        id=blk_id,
        type="database",
        db=db_id,
        views=[dict(id="v00112233445566", name="表格", layout="table", filters=[], sorts=[], hidden=[], widths={}, wrap={}, calc={})],
    )
    host["blocks"].append(db_block)
    db_obj = dict(
        id=db_id,
        title="协作任务表",
        page=host_id,
        seq=0,
        order=[],
        templates=[],
        columns=[dict(id="title", type="title", name="名称", width=260, options=[])],
    )
    commit(owner, state, {host_id: host}, {db_id: db_obj})
    post(owner, "grant", page=host_id, target=teammate_id, role=4)

    # Teammate creates a row inside owner's database
    t_state = post(teammate, "sync")
    row_id = "row0011223344556"
    row_page = dict(
        id=row_id,
        title="成员新建行",
        parent=host_id,
        db=db_id,
        num=1,
        props={},
        blocks=[dict(id="rb0011223344556", type="text", html="")],
        created=1,
        updated=1,
    )
    t_db = t_state["doc"]["dbs"][db_id]
    t_db["order"].append(row_id)
    t_db["seq"] = 1
    commit(teammate, t_state, {row_id: row_page}, {db_id: t_db})

    # Owner trashes the database (soft-deleting DB and its rows)
    o_state = post(owner, "sync")
    o_host = o_state["doc"]["pages"][host_id]
    o_host["blocks"] = [b for b in o_host["blocks"] if b["id"] != blk_id]
    o_db = o_state["doc"]["dbs"][db_id]
    o_db["trash"] = 123456
    o_db["removed"] = dict(block=db_block, index=0, rows=[row_id])
    o_row = o_state["doc"]["pages"][row_id]
    o_row["trash"] = 123456
    commit(owner, o_state, {host_id: o_host, row_id: o_row}, {db_id: o_db})

    # Owner permanently purges the trashed DB + teammate's row in one commit -> must succeed!
    p_state = post(owner, "sync")
    res = post(
        owner,
        "commit",
        since=p_state["rev"],
        access=p_state["access"],
        versions=dict(
            pages={row_id: p_state["versions"]["pages"][row_id]},
            dbs={db_id: p_state["versions"]["dbs"][db_id]},
        ),
        delta=dict(pages={row_id: None}, dbs={db_id: None}),
        label="永久删除数据库",
    )
    assert db_id not in res["doc"]["dbs"]
    assert row_id not in res["doc"]["pages"]


def test_workspace_update_bumps_access_and_deleted_workspace_returns_html_404_and_clears_cookie(tmp_path):
    """Updating workspace metadata bumps access; deleting clears child cookie and renders HTML 404 on visit."""
    site = Site(tmp_path / "team", origin="http://testserver", lab=True)
    app = app_for(site)
    owner = TestClient(app, base_url="http://testserver")
    _setup_owner(owner)

    created = _api(owner, "workspace-create", {"name": "待删空间", "icon": "🧪"}).json()
    wid = created["id"]
    prefix = f"/w/{wid}"

    before = _api(owner, "sync", prefix=prefix).json()
    p_before = _api(owner, "sync").json()
    upd = _api(owner, "workspace-update", {"name": "改名空间", "icon": "✨"}, prefix=prefix)
    assert upd.status_code == 200
    after = _api(owner, "sync", prefix=prefix).json()
    p_after = _api(owner, "sync").json()
    assert after["access"] > before["access"]
    assert p_after["access"] > p_before["access"]
    assert after["workspace"]["name"] == "改名空间"
    assert after["workspace"]["icon"] == "✨"

    del_resp = _api(owner, "workspace-delete", {"confirm": "改名空间"}, prefix=prefix)
    assert del_resp.status_code == 200
    set_cookie = del_resp.headers.get("set-cookie", "")
    assert f"/w/{wid}" in set_cookie and ("Max-Age=0" in set_cookie or "max-age=0" in set_cookie.lower())

    page_resp = owner.get(f"{prefix}/")
    assert page_resp.status_code == 404
    assert "text/html" in page_resp.headers.get("content-type", "")
    assert "返回默认工作空间" in page_resp.text
    assert 'href="/"' in page_resp.text


def test_iter7_workspace_create_isolates_prefs_password_revokes_child_sessions_and_delete_bumps_primary_access(tmp_path):
    from team.core import dump, load
    from team.sidebar import visible_layout

    site = Site(tmp_path / "team", origin="http://testserver", lab=True)
    app = app_for(site)
    owner = TestClient(app, base_url="http://testserver")
    _setup_owner(owner)

    # Set primary favorites, sidebar layout, and notify prefs
    psync = _api(owner, "sync").json()
    home_id = psync["doc"]["home"]
    _api(owner, "notify-prefs", {"prefs": {"mentions": False}})
    _api(owner, "sidebar-save", {
        "version": 0,
        "tabs": [{"id": "home", "name": "主页", "shortcuts": ["add", f"page:{home_id}"], "sections": ["private"], "options": {}}],
    })
    with site.db(True) as pdb:
        row = pdb.execute("SELECT id, prefs FROM users WHERE kind='owner'").fetchone()
        prefs = load(row["prefs"])
        prefs["favorites"] = [home_id]
        prefs["home"] = home_id
        pdb.execute("UPDATE users SET prefs=? WHERE id=?", (dump(prefs), row["id"]))

    # Create a child workspace: portable prefs (notify) copy over, workspace-specific home/favorites/sidebar must NOT leak!
    created = _api(owner, "workspace-create", {"name": "隔离空间", "icon": "🔒"}).json()
    wid = created["id"]
    prefix = f"/w/{wid}"
    child = site.manager.resolve(wid)
    with child.db() as cdb:
        cprefs = load(cdb.execute("SELECT prefs FROM users WHERE kind='owner'").fetchone()[0])
    assert "home" not in cprefs
    assert "favorites" not in cprefs
    assert "sidebar" not in cprefs
    assert cprefs.get("notify", {}).get("mentions") is False

    # Issue a direct child session, then change password in primary -> child sessions must be revoked!
    child_client = TestClient(app, base_url="http://testserver")
    login_child = _api(child_client, "login", {"username": "owner", "password": "password123456"}, prefix=prefix)
    assert login_child.status_code == 200
    with child.db() as cdb:
        assert cdb.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] >= 1

    pw_res = _api(owner, "password", {"old": "password123456", "password": "newpassword789012"})
    assert pw_res.status_code == 200
    with child.db() as cdb:
        assert cdb.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 0

    # Delete child workspace -> primary access epoch bumps cleanly and directory is removed after db closes
    p_before = _api(owner, "sync").json()["access"]
    del_res = _api(owner, "workspace-delete", {"confirm": "隔离空间"}, prefix=prefix)
    assert del_res.status_code == 200
    p_after = _api(owner, "sync").json()["access"]
    assert p_after > p_before
    assert not (tmp_path / "team" / "workspaces" / wid).exists()

    # visible_layout must not mutate caller dict
    class FakeScope:
        def role(self, pid): return 0
        def hidden(self, pid): return False
    orig = {"tabs": [{"id": "home", "shortcuts": ["add", "page:secret123"], "sections": ["private"], "options": {"private": {"limit": 0}}}]}
    filtered = visible_layout(FakeScope(), orig)
    assert "page:secret123" in orig["tabs"][0]["shortcuts"]
    assert "page:secret123" not in filtered["tabs"][0]["shortcuts"]


def test_independent_invites_with_same_name_are_distinct(server):
    from conftest import PW, add, connect, post

    app, owner, _ = server
    primary = add(app, owner, "alex")
    wid = post(owner, "workspace-create", name="Other")["id"]
    prefix = "/w/" + wid
    code = post(owner, "invite", path=prefix, kind="member")["code"]
    second = connect(app)
    post(second, "join", path=prefix, username="alex", name="Alex Two", password="other-fixture-12", invite=code)
    one = post(primary, "me")
    two = post(second, "me", path=prefix)
    assert one["user"]["id"] != two["user"]["id"]
    assert [w["id"] for w in one["workspaces"]] == [""]
    assert [w["id"] for w in two["workspaces"]] == [wid]
    post(primary, "sync", 401, path=prefix)
    post(primary, "profile", name="Updated")
    post(primary, "password", old=PW, password="new-primary-fixture")
    assert post(second, "me", path=prefix)["user"]["name"] == "Alex Two"
    post(connect(app), "login", path=prefix, username="alex", password="other-fixture-12")
    post(connect(app), "login", 401, path=prefix, username="alex", password="new-primary-fixture")


def _enable_general(owner, pid, path="", **options):
    from conftest import post

    args = dict(page=pid, role=1, **options)
    preview = post(owner, "public-preview", path=path, general=True, **args)
    post(owner, "web-link", path=path, scopeHash=preview["scopeHash"], **args)
    return post(owner, "sharing", path=path, page=pid)["general"]


def _open_page(client, pid, path="", **params):
    result = client.get(path + "/mode.json", headers={"X-Boundless-Open": pid}, params=params)
    assert result.status_code == 200 and result.headers["cache-control"] == "no-store"
    return result.json()


def test_general_web_access_is_independent_of_published_links(server):
    from conftest import connect, post

    app, owner, _ = server
    pid = post(owner, "sync")["doc"]["home"]
    visitor = connect(app)
    post(owner, "link", page=pid, role=4, days=7, children=True, uploads=True)
    published = post(owner, "sharing", page=pid)["public"]
    assert "guestCode" not in _open_page(visitor, pid)
    general = _enable_general(owner, pid, days=1)
    assert set(general) == {"role", "records", "expires"} and general["role"] == 1
    assert not general["records"] and general["expires"] < published["expires"]
    assert post(owner, "sync")["published"][pid] == published["expires"]
    overview = post(owner, "public-links")
    assert overview["access"] == post(owner, "sharing", page=pid)["access"]
    listed = overview["links"]
    assert len(listed) == 2
    assert next(item for item in listed if item["general"] is True)["code"] == ""
    assert next(item for item in listed if item["general"] is False)["code"] == published["code"]
    mode = _open_page(visitor, pid)
    code = mode["guestCode"]
    assert code and published["code"] not in str(mode) and "opening" not in mode
    web, old = "/s/" + code, "/s/" + published["code"]
    assert visitor.get(web + "/").status_code == visitor.get(old + "/").status_code == 200
    state = post(visitor, "sync", path=web)
    assert state["public"] and not state["upload"]
    assert state["share"] == {"records": False, "children": False, "general": True, "noCreate": []}
    post(visitor, "comment", 403, path=web, page=pid, body="Read only")
    assert "guestCode" not in _open_page(visitor, pid, path=old)
    post(owner, "link", page=pid, role=0)
    assert visitor.get(old + "/").status_code == 410
    assert _open_page(visitor, pid)["guestCode"] == code and post(visitor, "sync", path=web)["public"]
    assert post(owner, "sync")["published"][pid] == general["expires"]
    post(owner, "link", page=pid, role=1)
    published = post(owner, "sharing", page=pid)["public"]
    post(owner, "web-link", page=pid, role=0, access=post(owner, "sync")["access"])
    assert visitor.get(web + "/").status_code == 410
    assert "guestCode" not in _open_page(visitor, pid)
    assert visitor.get("/s/" + published["code"] + "/").status_code == 200
    meta = post(owner, "sharing", page=pid)
    assert meta["general"] is None and meta["public"] == published


def test_general_web_access_requires_owner_preview_and_fresh_permissions(server):
    from conftest import add, commit, connect, post

    app, owner, _ = server
    peer = add(app, owner, "web-peer")
    uid = post(peer, "me")["user"]["id"]
    pid = post(owner, "sync")["doc"]["home"]
    visitor = connect(app)
    args = {"page": pid, "role": 1}
    post(owner, "web-link", 409, **args)
    preview = post(owner, "public-preview", general=True, **args)["scopeHash"]
    before = post(owner, "sync")
    post(owner, "web-link", 409, **args, scopeHash=preview, access=before["access"] - 1)
    post(owner, "web-link", 409, **args, scopeHash=preview, records=True)
    for extra in ({"children": True}, {"uploads": True}, {"rotate": True}, {"role": 4}, {"role": 2}):
        post(owner, "web-link", 422, **{**args, **extra}, scopeHash=preview)
    page = before["doc"]["pages"][pid]
    page["title"] = "Changed after preview"
    commit(owner, before, {pid: page})
    post(owner, "web-link", 409, **args, scopeHash=preview)
    assert "guestCode" not in _open_page(visitor, pid)
    _enable_general(owner, pid, access=post(owner, "sync")["access"])
    post(owner, "web-link", 409, **args, records=True)
    assert _open_page(visitor, pid)["guestCode"] == _open_page(peer, pid)["guestCode"]
    assert "guestCode" not in _open_page(visitor, pid, page=pid)
    assert "guestCode" not in _open_page(owner, pid)
    assert "guestCode" not in _open_page(peer, pid, page=pid)
    assert not _open_page(peer, pid, page=pid)["pageAccess"]
    path = "/s/" + _open_page(peer, pid)["guestCode"]
    assert peer.get(path + "/").status_code == 200
    assert "accountPage" not in _open_page(peer, pid, path=path)
    post(owner, "grant", page=pid, target=uid, role=5)
    assert _open_page(peer, pid, path=path)["accountPage"] == pid
    assert "guestCode" not in _open_page(peer, pid)
    assert _open_page(peer, pid, page=pid)["pageAccess"]
    assert post(peer, "sharing", page=pid).get("general") is None
    access = post(owner, "sync")["access"]
    post(peer, "web-link", 403, page=pid, role=0, access=access)
    post(owner, "web-link", 409, page=pid, role=0)
    post(owner, "web-link", 409, page=pid, role=0, access=access - 1)
    post(owner, "web-link", page=pid, role=0, access=access)
    assert "guestCode" not in _open_page(visitor, pid)


def test_general_web_access_records_are_opt_in_and_children_stay_private(server):
    from conftest import commit, connect, post
    from test_policies import group_db

    from notebook_api import make_page

    app, owner, _ = server
    pid, did, first, second = group_db(owner, post(owner, "me")["user"]["id"])
    child = make_page("Private child", pid)
    commit(owner, post(owner, "sync"), {child["id"]: child})
    visitor = connect(app)
    _enable_general(owner, pid)
    path = "/s/" + _open_page(visitor, pid)["guestCode"]
    assert visitor.get(path + "/").status_code == 200
    initial = post(visitor, "sync", path=path)["doc"]
    assert set(initial["pages"]) == {pid} and not initial["dbs"]
    _enable_general(owner, pid, records=True, keepExpiry=True)
    shared = post(visitor, "sync", path=path)["doc"]
    assert set(shared["pages"]) == {pid, first, second} and set(shared["dbs"]) == {did}
    for other in (first, second, child["id"]):
        assert "guestCode" not in _open_page(visitor, other)
    post(owner, "make-private", page=pid, access=post(owner, "sync")["access"])
    assert "guestCode" not in _open_page(visitor, pid) and visitor.get(path + "/").status_code == 410


def test_general_web_access_isolated_to_the_exact_workspace_and_browser(server):
    from conftest import add, connect, post

    app, owner, _ = server
    peer = add(app, owner, "general-peer")
    visitor = connect(app)
    prefix = "/w/" + post(owner, "workspace-create", name="Web examples")["id"]
    pid = post(owner, "sync", path=prefix)["doc"]["home"]
    _enable_general(owner, pid, path=prefix)
    code = _open_page(visitor, pid, path=prefix)["guestCode"]
    assert "guestCode" not in _open_page(owner, pid, path=prefix)
    assert "guestCode" not in _open_page(visitor, pid)
    assert "guestCode" not in _open_page(visitor, "~home", path=prefix)
    assert "guestCode" not in _open_page(visitor, pid, path=prefix, page=pid)
    assert visitor.get(prefix + "/s/" + code + "/").status_code == 200
    assert visitor.get("/s/" + code + "/").status_code == 410
    assert post(owner, "public-links")["links"] == []
    primary = post(owner, "sync")["doc"]["home"]
    _enable_general(owner, primary)
    token = post(peer, "api-create", name="Synthetic reader", write=False)["token"]
    with TestClient(app, headers={"Authorization": "Bearer " + token, "X-Boundless": "1"}) as api:
        assert "guestCode" not in _open_page(api, primary)


def test_general_web_access_checks_expiry_hidden_ancestors_and_purge(server):
    from conftest import commit, connect, post

    from notebook_api import make_page

    app, owner, site = server
    visitor = connect(app)
    state = post(owner, "sync")
    parent = make_page("Temporary parent")
    child = make_page("Temporary child", parent["id"])
    pid = child["id"]
    commit(owner, state, {parent["id"]: parent, pid: child})
    post(owner, "link", page=pid, role=1)
    old = post(owner, "sharing", page=pid)["public"]["code"]
    _enable_general(owner, pid)
    original = _open_page(visitor, pid)["guestCode"]
    with site.db(True) as db:
        db.execute("UPDATE web_links SET expires=1 WHERE pid=?", (pid,))
    assert "guestCode" not in _open_page(visitor, pid)
    assert visitor.get("/s/" + original + "/").status_code == 410
    assert visitor.get("/s/" + old + "/").status_code == 200
    _enable_general(owner, pid)
    renewed = _open_page(visitor, pid)["guestCode"]
    assert renewed not in (original, old)
    assert visitor.get("/s/" + renewed + "/").status_code == 200
    state = post(owner, "sync")
    parent = state["doc"]["pages"][parent["id"]]
    parent["trash"] = 123
    commit(owner, state, {parent["id"]: parent})
    assert "guestCode" not in _open_page(visitor, pid)
    assert visitor.get("/s/" + renewed + "/").status_code == 410
    commit(owner, post(owner, "sync"), {pid: None, parent["id"]: None})
    with site.db() as db:
        assert not db.execute("SELECT 1 FROM access_links WHERE pid=?", (pid,)).fetchone()


def test_general_web_access_does_not_follow_templates_or_nested_sources(server):
    from copy import deepcopy
    from conftest import commit, connect, post
    from notebook_api import make_page
    from team.core import uid
    from test_policies import group_db

    app, owner, _ = server
    pid, did, first, second = group_db(owner, post(owner, "me")["user"]["id"])
    before = post(owner, "sync")
    original = before["doc"]["dbs"][did]
    row = before["doc"]["pages"][first]
    view = deepcopy(next(b for b in before["doc"]["pages"][pid]["blocks"] if b.get("db") == did))
    other = uid()
    view.update(id=uid(), db=other)
    view["views"][0]["id"] = uid()
    row["blocks"].append(view)
    secret = make_page("Nested private row", first, db=other, num=1)
    template = make_page("Private template", pid, db=did, template=True)
    nested = dict(deepcopy(original), id=other, page=first, title="Nested database", seq=1, order=[secret["id"]])
    original.update(templates=[template["id"]], default=template["id"])
    commit(owner, before, {first: row, secret["id"]: secret, template["id"]: template}, {did: original, other: nested})

    options = dict(page=pid, role=1, records=True)
    checked = post(owner, "public-preview", general=True, **options)
    assert (checked["records"], checked["databases"]) == (2, 1)
    other_mode = post(owner, "public-preview", **options)
    assert other_mode["records"] > checked["records"]
    post(owner, "web-link", 409, **options, scopeHash=other_mode["scopeHash"])
    post(owner, "web-link", **options, scopeHash=checked["scopeHash"])
    visitor = connect(app)
    path = "/s/" + _open_page(visitor, pid)["guestCode"]
    assert visitor.get(path + "/").status_code == 200
    doc = post(visitor, "sync", path=path)["doc"]
    assert set(doc["pages"]) == {pid, first, second}
    assert set(doc["dbs"]) == {did}
    assert not doc["dbs"][did]["templates"] and not doc["dbs"][did].get("default")
    assert all(b.get("db") != other for b in doc["pages"][first]["blocks"])
    assert all(title not in str(doc) for title in ("Private template", "Nested private row", "Nested database"))


def test_general_web_access_lost_on_transfer_or_author_deactivation(server):
    from conftest import add, connect, post

    app, owner, _ = server
    visitor = connect(app)
    for change in ("transfer", "disable", "role"):
        author = add(app, owner, "web-author-" + change)
        state = post(author, "sync")
        pid = state["doc"]["home"]
        post(author, "link", page=pid, role=1)
        old = post(author, "sharing", page=pid)["public"]["code"]
        _enable_general(author, pid)
        code = _open_page(visitor, pid)["guestCode"]
        for token in (code, old):
            assert visitor.get("/s/" + token + "/").status_code == 200
        if change == "transfer":
            post(author, "transfer", page=pid, target=post(owner, "me")["user"]["id"])
        elif change == "disable":
            post(owner, "disable", user=state["user"]["id"], disabled=True)
        else:
            post(owner, "role", user=state["user"]["id"], kind="guest")
        assert "guestCode" not in _open_page(visitor, pid)
        for token in (code, old):
            assert visitor.get("/s/" + token + "/").status_code == 410


def test_general_web_access_honors_current_record_restrictions(server):
    from conftest import connect, post
    from test_policies import group_db

    app, owner, _ = server
    visitor = connect(app)
    host, did, record, _ = group_db(owner, post(owner, "me")["user"]["id"])
    _enable_general(owner, record)
    assert _open_page(visitor, record)["guestCode"]
    post(owner, "rules", page=host, db=did, rules={"person": "assignee", "onlyAssigned": True})
    assert "guestCode" not in _open_page(visitor, record)


def test_general_web_access_marks_mcp_edits_as_public(server):
    from conftest import post
    from test_tool_policy import connect

    app, owner, _ = server
    pid = post(owner, "sync")["doc"]["home"]
    call = connect(app, owner, ("read", "update"), pages=[pid])
    args = {"page_id": pid, "markdown": "Preview only", "dry_run": True}
    assert not call("append_markdown", **args)["requiresApproval"]
    _enable_general(owner, pid)
    conflict = call("append_markdown", status=409, **args)
    assert conflict["code"] == "revision_required"
    result = call("append_markdown", if_revision=post(owner, "sync")["rev"], **args)
    assert result["audience"] == "public" and not result["requiresApproval"]
    post(owner, "web-link", page=pid, role=0, access=post(owner, "public-links")["access"])
    assert not call("append_markdown", **args)["requiresApproval"]


def test_primary_sync_distinguishes_registry_removals(server):
    from conftest import ORIGIN, add, post, public

    from team.access import Scope, identify
    from team.core import uid
    from team.http import cookie
    from team.workspace import snapshot

    app, owner, site = server
    first, second, third = [
        "/w/" + post(owner, "workspace-create", name=name)["id"] for name in ("Alpha", "Beta", "Gamma")
    ]
    assert "registryAccessFloor" not in post(owner, "sync", path=first)
    pid = post(owner, "sync")["doc"]["home"]
    guest = add(app, owner, "invitee", kind="guest", page=pid, role=4)
    visitor, path, anonymous = public(app, owner, pid)
    assert "registryAccessFloor" not in anonymous
    post(owner, "workspace-delete", 422, first, confirm="Wrong")
    before = post(guest, "sync")
    assert "registryAccessFloor" not in before and before["full"]

    # Pin a read transaction across the deletion. Its two counters must agree.
    with site.db() as db, owner.websocket_connect("/live", headers={"origin": ORIGIN}) as ws:
        pinned = Scope(db, identify(db, owner.cookies.get(cookie(site, ""))))
        post(owner, "workspace-delete", path=first, confirm="Alpha")
        assert ws.receive_json() == {"events": ["sync"]}
        old = snapshot(pinned)
        assert old["access"] == before["access"] and "registryAccessFloor" not in old
    after = post(guest, "sync", since=before["rev"], access=before["access"])
    assert after["full"] and after["rev"] == before["rev"]
    assert after["access"] == before["access"] + 1 and after["registryAccessFloor"] == before["access"]
    idle = post(guest, "sync", since=after["rev"], access=after["access"])
    assert not idle["full"] and not idle["doc"]["pages"] and idle["registryAccessFloor"] == before["access"]
    assert "registryAccessFloor" not in post(visitor, "sync", path=path)

    page = dict(after["doc"]["pages"][pid], title="Draft")
    args = {
        "request": uid(),
        "versions": after["versions"],
        "since": after["rev"],
        "access": after["access"],
        "delta": {"pages": {pid: page}},
    }
    ack = post(guest, "commit", **args)
    assert not ack["full"] and ack["doc"]["pages"][pid]["title"] == "Draft"
    retry = post(guest, "commit", **args)
    assert retry["duplicate"] and ack["registryAccessFloor"] == retry["registryAccessFloor"] == before["access"]
    post(guest, "commit", 409, **args, label="different request")

    post(owner, "workspace-delete", path=third, confirm="Gamma")
    consecutive = post(guest, "sync")
    assert consecutive["access"] == before["access"] + 2
    assert consecutive["registryAccessFloor"] == before["access"]

    # A revocation and another deletion may coalesce into one invalidation.
    post(owner, "grant", page=pid, target=before["user"]["id"], role=0)
    revoked = post(owner, "sync")
    assert "registryAccessFloor" not in revoked
    post(owner, "workspace-delete", path=second, confirm="Beta")
    mixed = post(guest, "sync", since=ack["rev"], access=ack["access"])
    assert mixed["full"] and pid not in mixed["doc"]["pages"]
    assert mixed["access"] > ack["access"] + 1 and mixed["registryAccessFloor"] == revoked["access"]
    post(guest, "commit", 403, **{**args, "request": uid()})
    with site.db(True) as db:
        db.execute("UPDATE meta SET v='2.0' WHERE k='registry_access_span'")
    corrupt = post(owner, "sync")
    assert corrupt["access"] == mixed["access"] and "registryAccessFloor" not in corrupt


def test_primary_sync_preserves_span_across_secondary_renames_and_truncates_on_acl(server):
    from conftest import add, post

    from team.core import uid

    app, owner, _site = server
    ws_a = "/w/" + post(owner, "workspace-create", name="Alpha")["id"]
    ws_b = "/w/" + post(owner, "workspace-create", name="Beta")["id"]
    pid = post(owner, "sync")["doc"]["home"]
    guest = add(app, owner, "rename_guest", kind="guest", page=pid, role=4)

    before = post(guest, "sync")
    assert "registryAccessFloor" not in before

    # Consecutive pure-directory ops: delete -> create -> workspace-update -> commit sync_name -> delete
    post(owner, "workspace-delete", path=ws_a, confirm="Alpha")
    ws_c = "/w/" + post(owner, "workspace-create", name="Gamma")["id"]
    post(owner, "workspace-update", path=ws_c, name="GammaRenamed", icon="📁")
    child_sync = post(owner, "sync", path=ws_c)
    post(
        owner,
        "commit",
        path=ws_c,
        request=uid(),
        since=child_sync["rev"],
        access=child_sync["access"],
        versions=child_sync["versions"],
        delta={"name": "GammaCommitted"},
    )
    post(owner, "workspace-delete", path=ws_c, confirm="GammaCommitted")

    after_dir = post(guest, "sync", since=before["rev"], access=before["access"])
    assert after_dir["full"]
    assert after_dir["access"] == before["access"] + 4
    assert after_dir["registryAccessFloor"] == before["access"]

    # Real ACL revoke followed by secondary workspace rename MUST truncate the span at post-revoke epoch
    post(owner, "grant", page=pid, target=before["user"]["id"], role=0)
    revoked = post(owner, "sync")
    assert "registryAccessFloor" not in revoked
    post(owner, "workspace-update", path=ws_b, name="BetaRenamed")
    after_mixed = post(guest, "sync", since=after_dir["rev"], access=after_dir["access"])
    assert after_mixed["full"] and pid not in after_mixed["doc"]["pages"]
    assert after_mixed["access"] == revoked["access"] + 1
    assert after_mixed["registryAccessFloor"] == revoked["access"]
    assert after_mixed["registryAccessFloor"] > after_dir["access"]
