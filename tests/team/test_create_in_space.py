"""Atomic commit.createInSpace contract tests (shared across Python ASGI and Rust wire compat)."""

from __future__ import annotations

import copy

import pytest
from conftest import ORIGIN, add, commit, post, public

import notebook_api as api


def _db_page_row(site, pid):
    with site.db() as db:
        row = db.execute("SELECT id,owner,space,parent,dbid,trash,rev FROM pages WHERE id=?", (pid,)).fetchone()
        return dict(row) if row else None


def _db_counters(site):
    with site.db() as db:
        rev = db.execute("SELECT COALESCE(MAX(rev),0) FROM events").fetchone()[0]
        access = int(db.execute("SELECT v FROM meta WHERE k='access'").fetchone()[0])
        pages = db.execute("SELECT COUNT(*) FROM pages").fetchone()[0]
        receipts = db.execute("SELECT COUNT(*) FROM receipts").fetchone()[0]
        return {"rev": rev, "access": access, "pages": pages, "receipts": receipts}


def _commit_in_space(client, state, pages, create_in_space, *, status=200, request_id=None, path="", dbs=None, **extra):
    delta = {"pages": pages}
    if dbs is not None:
        delta["dbs"] = dbs
    body = dict(
        delta=delta,
        versions=state["versions"],
        since=state["rev"],
        access=state["access"],
        label="新建团队页面",
        **extra,
    )
    if create_in_space is not ...:
        body["createInSpace"] = create_in_space
    if request_id is not None:
        body["request"] = request_id
    return post(client, "commit", status, path, **body)


def test_create_in_space_happy_path_visibility_broadcast_and_null_noop(server):
    app, owner, site = server
    editor = add(app, owner, "sp_editor")
    viewer = add(app, owner, "sp_viewer")
    outsider = add(app, owner, "sp_outsider")

    editor_id = post(editor, "me")["user"]["id"]
    viewer_id = post(viewer, "me")["user"]["id"]

    space_id = post(owner, "space", name="研发空间", visibility="private")["id"]
    post(owner, "membership", id=space_id, user=editor_id, role=4)
    post(owner, "membership", id=space_id, user=viewer_id, role=1)

    state = post(editor, "sync")
    new_page = api.make_page("架构评审", markdown="单事务直接归入团队空间")
    pid = new_page["id"]
    req_id = api.new_id()

    with viewer.websocket_connect("/live", headers={"origin": ORIGIN}) as ws:
        res = _commit_in_space(
            editor,
            state,
            {pid: new_page},
            {"page": pid, "space": space_id},
            request_id=req_id,
        )
        got_sync = False
        for _ in range(4):
            pkt = ws.receive_json()
            if "sync" in pkt.get("events", []):
                got_sync = True
                break
        assert got_sync

    assert res["full"] is False
    assert res["commit"] == res["rev"] == state["rev"] + 1
    assert res["access"] == state["access"]
    assert "duplicate" not in res
    assert pid in res["doc"]["pages"]
    assert res["areas"][pid] == space_id
    assert res["roles"][pid] == 5
    assert res["owners"][pid] is True

    row = _db_page_row(site, pid)
    assert row is not None
    assert row["owner"] == editor_id
    assert row["space"] == space_id
    assert row["parent"] is None
    assert row["dbid"] is None
    assert row["trash"] == 0

    # Space owner and viewer both receive the page in the teamspace.
    cursor = {"since": state["rev"], "access": state["access"]}
    owner_snap = post(owner, "sync", **cursor)
    assert not owner_snap["full"]
    assert owner_snap["areas"][pid] == space_id
    assert owner_snap["roles"][pid] == 5
    assert owner_snap["owners"][pid] is False

    viewer_snap = post(viewer, "sync", **cursor)
    assert not viewer_snap["full"]
    assert viewer_snap["areas"][pid] == space_id
    assert viewer_snap["roles"][pid] == 1
    assert viewer_snap["owners"][pid] is False

    # Non-member cannot see the page at all.
    outsider_snap = post(outsider, "sync", **cursor)
    assert not outsider_snap["full"]
    assert pid not in outsider_snap["doc"]["pages"]
    assert pid not in outsider_snap.get("areas", {})

    # A real revocation must still force a full projection without that page.
    post(owner, "membership", id=space_id, user=viewer_id, role=0)
    revoked = post(viewer, "sync", since=viewer_snap["rev"], access=viewer_snap["access"])
    assert revoked["full"] and revoked["access"] > viewer_snap["access"]
    assert pid not in revoked["doc"]["pages"] and pid not in revoked["areas"]

    # Space owner (role=5) can also create directly in an open teamspace.
    open_space = post(owner, "space", name="公开协作", visibility="open")["id"]
    owner_state = post(owner, "sync")
    owner_page = api.make_page("公告")
    owner_res = _commit_in_space(
        owner,
        owner_state,
        {owner_page["id"]: owner_page},
        {"page": owner_page["id"], "space": open_space},
        request_id=api.new_id(),
    )
    assert owner_res["areas"][owner_page["id"]] == open_space
    assert _db_page_row(site, owner_page["id"])["space"] == open_space

    # Explicit createInSpace=None keeps exact existing private-page commit behavior.
    priv_state = post(editor, "sync")
    priv_page = api.make_page("私人草稿")
    priv_res = _commit_in_space(
        editor,
        priv_state,
        {priv_page["id"]: priv_page},
        None,
        request_id=api.new_id(),
    )
    assert priv_res["access"] == priv_state["access"]
    assert priv_res["areas"][priv_page["id"]] == "mine"
    assert _db_page_row(site, priv_page["id"])["space"] is None


def test_create_in_space_idempotent_retry_and_fingerprint_conflict(server):
    app, owner, site = server
    editor = add(app, owner, "idem_editor")
    editor_id = post(editor, "me")["user"]["id"]
    space_id = post(owner, "space", name="幂等空间", visibility="private")["id"]
    other_space = post(owner, "space", name="另一空间", visibility="private")["id"]
    post(owner, "membership", id=space_id, user=editor_id, role=4)
    post(owner, "membership", id=other_space, user=editor_id, role=4)

    state = post(editor, "sync")
    new_page = api.make_page("幂等页")
    pid = new_page["id"]
    req_id = api.new_id()

    first = _commit_in_space(
        editor,
        state,
        {pid: new_page},
        {"page": pid, "space": space_id},
        request_id=req_id,
    )
    after_first = _db_counters(site)

    # Exact retry with the same request id returns 200 duplicate without duplicating or failing "already exists".
    replay = _commit_in_space(
        editor,
        state,
        {pid: new_page},
        {"page": pid, "space": space_id},
        request_id=req_id,
    )
    assert replay["duplicate"] is True
    assert replay["commit"] == first["commit"]
    assert replay["rev"] == first["rev"]
    assert replay["access"] == first["access"]
    assert replay["full"] is False
    assert replay["areas"][pid] == space_id
    assert _db_counters(site) == after_first

    # Another space member edits the page; replaying original request keeps peer's edit and still returns duplicate=True.
    owner_state = post(owner, "sync")
    edited = copy.deepcopy(owner_state["doc"]["pages"][pid])
    edited["title"] = "协作者更新后的标题"
    commit(owner, owner_state, {pid: edited})
    live_rev = post(owner, "sync")["rev"]

    replay_after_edit = _commit_in_space(
        editor,
        state,
        {pid: new_page},
        {"page": pid, "space": space_id},
        request_id=req_id,
    )
    assert replay_after_edit["duplicate"] is True
    assert replay_after_edit["commit"] == first["commit"] < live_rev
    assert replay_after_edit["rev"] == live_rev
    assert replay_after_edit["doc"]["pages"][pid]["title"] == "协作者更新后的标题"
    assert replay_after_edit["areas"][pid] == space_id

    # Reusing the same request id with a mutated createInSpace target or payload is rejected 409.
    _commit_in_space(
        editor,
        state,
        {pid: new_page},
        {"page": pid, "space": other_space},
        request_id=req_id,
        status=409,
    )
    assert _db_page_row(site, pid)["space"] == space_id

    # Even if the creator's space role is later downgraded, exact retry of the committed request still returns duplicate=True.
    post(owner, "membership", id=space_id, user=editor_id, role=1)
    replay_after_downgrade = _commit_in_space(
        editor,
        state,
        {pid: new_page},
        {"page": pid, "space": space_id},
        request_id=req_id,
    )
    assert replay_after_downgrade["duplicate"] is True
    assert replay_after_downgrade["commit"] == first["commit"]
    assert replay_after_downgrade["areas"][pid] == space_id


def test_create_in_space_bundled_with_unsynced_edit_is_atomic(server):
    app, owner, site = server
    editor = add(app, owner, "bundle_editor")
    editor_id = post(editor, "me")["user"]["id"]
    space_id = post(owner, "space", name="混合提交空间", visibility="private")["id"]
    post(owner, "membership", id=space_id, user=editor_id, role=4)

    state = post(editor, "sync")
    private_id = state["doc"]["home"]
    private_edited = copy.deepcopy(state["doc"]["pages"][private_id])
    private_edited["title"] = "未同步的私人修改"

    team_page = api.make_page("团队新页")
    tid = team_page["id"]

    res = _commit_in_space(
        editor,
        state,
        {private_id: private_edited, tid: team_page},
        {"page": tid, "space": space_id},
        request_id=api.new_id(),
    )
    assert res["areas"][tid] == space_id
    assert res["areas"][private_id] == "mine"
    assert res["doc"]["pages"][private_id]["title"] == "未同步的私人修改"
    assert _db_page_row(site, tid)["space"] == space_id
    assert _db_page_row(site, private_id)["space"] is None

    # Space colleague sees team_page in space_id, never private_id.
    owner_snap = post(owner, "sync")
    assert owner_snap["areas"][tid] == space_id
    assert private_id not in owner_snap["doc"]["pages"]


def test_create_in_space_rejects_existing_and_purged_page_smuggling(server):
    app, owner, site = server
    editor = add(app, owner, "smuggle_editor")
    editor_id = post(editor, "me")["user"]["id"]
    space_id = post(owner, "space", name="防偷渡空间", visibility="private")["id"]
    post(owner, "membership", id=space_id, user=editor_id, role=4)

    editor_state = post(editor, "sync")
    existing_id = editor_state["doc"]["home"]
    existing_page = copy.deepcopy(editor_state["doc"]["pages"][existing_id])
    existing_page["title"] = "试图偷渡已有页面"
    before = _db_counters(site)

    # 1. Existing own page WITH versions -> 409, ownership & space unchanged.
    _commit_in_space(
        editor,
        editor_state,
        {existing_id: existing_page},
        {"page": existing_id, "space": space_id},
        request_id=api.new_id(),
        status=409,
    )
    # 2. Existing own page WITHOUT versions -> still 409!
    no_ver_state = dict(editor_state, versions={"pages": {}, "dbs": {}})
    _commit_in_space(
        editor,
        no_ver_state,
        {existing_id: existing_page},
        {"page": existing_id, "space": space_id},
        request_id=api.new_id(),
        status=409,
    )
    assert _db_counters(site) == before
    assert _db_page_row(site, existing_id)["space"] is None
    assert post(editor, "sync")["doc"]["pages"][existing_id]["title"] != "试图偷渡已有页面"

    # 3. Another user's private page -> 403 (zero existence oracle), completely untouched.
    owner_private_id = post(owner, "sync")["doc"]["home"]
    forged = api.make_page("伪造他人页")
    forged["id"] = owner_private_id
    _commit_in_space(
        editor,
        no_ver_state,
        {owner_private_id: forged},
        {"page": owner_private_id, "space": space_id},
        request_id=api.new_id(),
        status=403,
    )
    assert _db_counters(site) == before
    assert _db_page_row(site, owner_private_id)["space"] is None

    # 4. Permanently purged page ID -> 409, cannot resurrect via createInSpace.
    doomed = api.make_page("待彻底删除")
    did = doomed["id"]
    st = commit(editor, post(editor, "sync"), {did: doomed})
    st = commit(editor, st, {did: {**doomed, "trash": 123}})
    st = commit(editor, st, {did: None})
    before_resurrect = _db_counters(site)
    reborn = api.make_page("借尸还魂")
    reborn["id"] = did
    _commit_in_space(
        editor,
        st,
        {did: reborn},
        {"page": did, "space": space_id},
        request_id=api.new_id(),
        status=409,
    )
    assert _db_counters(site) == before_resurrect
    assert _db_page_row(site, did) is None

    # 5. Brand-new page carrying a stale versions cursor -> 409, zero orphan page.
    fresh = api.make_page("带伪造版本的新页")
    bad_ver_state = copy.deepcopy(st)
    bad_ver_state["versions"]["pages"][fresh["id"]] = 1
    _commit_in_space(
        editor,
        bad_ver_state,
        {fresh["id"]: fresh},
        {"page": fresh["id"], "space": space_id},
        request_id=api.new_id(),
        status=409,
    )
    assert _db_counters(site) == before_resurrect
    assert _db_page_row(site, fresh["id"]) is None


def test_create_in_space_rejects_unauthorized_roles_guests_and_public_with_zero_orphan(server):
    app, owner, site = server
    owner_home = post(owner, "sync")["doc"]["home"]
    space_private = post(owner, "space", name="受限空间", visibility="private")["id"]
    space_open = post(owner, "space", name="开放空间", visibility="open")["id"]

    viewer = add(app, owner, "role1_viewer")
    commenter = add(app, owner, "role2_commenter")
    content_user = add(app, owner, "role3_content")
    non_member = add(app, owner, "role0_member")
    guest = add(app, owner, "ext_guest", "guest", owner_home, 4)
    visitor, pub_path, pub_state = public(app, owner, owner_home)

    post(owner, "membership", id=space_private, user=post(viewer, "me")["user"]["id"], role=1)
    post(owner, "membership", id=space_private, user=post(commenter, "me")["user"]["id"], role=2)
    post(owner, "membership", id=space_private, user=post(content_user, "me")["user"]["id"], role=3)

    before = _db_counters(site)
    cases = [
        (viewer, "", space_private),
        (commenter, "", space_private),
        (content_user, "", space_private),
        (non_member, "", space_private),
        (non_member, "", space_open),
        (guest, "", space_private),
        (visitor, pub_path, space_private),
    ]
    for client, path, target_space in cases:
        st = pub_state if path else post(client, "sync")
        orphan = api.make_page("不应落库的孤儿页")
        _commit_in_space(
            client,
            st,
            {orphan["id"]: orphan},
            {"page": orphan["id"], "space": target_space},
            request_id=api.new_id(),
            path=path,
            status=403,
        )
        assert _db_page_row(site, orphan["id"]) is None

    assert _db_counters(site) == before


def test_create_in_space_rejects_missing_deleted_and_non_teamspace_targets(server):
    app, owner, site = server
    editor = add(app, owner, "space_check_editor")
    editor_id = post(editor, "me")["user"]["id"]

    doomed_space = post(owner, "space", name="待解散空间", visibility="private")["id"]
    post(owner, "membership", id=doomed_space, user=editor_id, role=4)
    post(owner, "remove-space", id=doomed_space)

    perm_group = post(owner, "space", name="权限群组", kind="group", visibility="private")["id"]
    post(owner, "membership", id=perm_group, user=editor_id, role=4)
    outsider = add(app, owner, "group_outsider")

    before = _db_counters(site)
    editor_state = post(editor, "sync")

    # 1. Missing space ID -> 403 (anti-enumeration parity with move-space, client forced reload).
    p_missing = api.make_page("不存在空间")
    _commit_in_space(
        editor,
        editor_state,
        {p_missing["id"]: p_missing},
        {"page": p_missing["id"], "space": "missing_space_000"},
        request_id=api.new_id(),
        status=403,
    )
    assert _db_page_row(site, p_missing["id"]) is None

    # 2. Deleted space -> 403, zero orphan page.
    p_deleted = api.make_page("已解散空间")
    _commit_in_space(
        editor,
        editor_state,
        {p_deleted["id"]: p_deleted},
        {"page": p_deleted["id"], "space": doomed_space},
        request_id=api.new_id(),
        status=403,
    )
    assert _db_page_row(site, p_deleted["id"]) is None

    # 3. Reserved non-space area literals -> 400, zero orphan page.
    for literal in ("private", "mine", "shared"):
        p_lit = api.make_page("保留区域名")
        _commit_in_space(
            editor,
            editor_state,
            {p_lit["id"]: p_lit},
            {"page": p_lit["id"], "space": literal},
            request_id=api.new_id(),
            status=400,
        )
        assert _db_page_row(site, p_lit["id"]) is None

    # 4. Member of a permission group (kind='group') -> 400 (not a teamspace), zero orphan page.
    p_group = api.make_page("群组非团队空间")
    _commit_in_space(
        editor,
        editor_state,
        {p_group["id"]: p_group},
        {"page": p_group["id"], "space": perm_group},
        request_id=api.new_id(),
        status=400,
    )
    assert _db_page_row(site, p_group["id"]) is None

    # 5. Non-member targeting a private permission group -> 403 (zero existence oracle).
    outsider_state = post(outsider, "sync")
    p_group_out = api.make_page("外部探测群组")
    _commit_in_space(
        outsider,
        outsider_state,
        {p_group_out["id"]: p_group_out},
        {"page": p_group_out["id"], "space": perm_group},
        request_id=api.new_id(),
        status=403,
    )
    assert _db_page_row(site, p_group_out["id"]) is None

    assert _db_counters(site) == before


def test_create_in_space_rejects_malformed_and_invalid_page_payloads(server):
    _, owner, site = server
    space_id = post(owner, "space", name="校验空间", visibility="private")["id"]
    state = post(owner, "sync")
    root_id = state["doc"]["home"]
    before = _db_counters(site)

    # 1. Malformed createInSpace shapes -> 400.
    p_valid = api.make_page("合法新页")
    pid = p_valid["id"]
    malformed_specs = [
        "",
        123,
        True,
        False,
        [],
        {},
        {"page": pid},
        {"space": space_id},
        {"page": pid, "space": space_id, "extra": 1},
        {"page": "", "space": space_id},
        {"page": pid, "space": ""},
        {"page": 123, "space": space_id},
        {"page": pid, "space": None},
        {"page": "bad id!", "space": space_id},
        {"page": pid, "space": "bad space!"},
    ]
    for spec in malformed_specs:
        _commit_in_space(owner, state, {pid: p_valid}, spec, request_id=api.new_id(), status=400)
        assert _db_page_row(site, pid) is None

    # 2. Target page absent from delta.pages -> 400.
    _commit_in_space(owner, state, {}, {"page": pid, "space": space_id}, request_id=api.new_id(), status=400)
    post(
        owner,
        "commit",
        400,
        delta={},
        versions=state["versions"],
        since=state["rev"],
        access=state["access"],
        createInSpace={"page": pid, "space": space_id},
    )

    # 3. Target page is null deletion -> 400.
    _commit_in_space(
        owner,
        state,
        {root_id: None},
        {"page": root_id, "space": space_id},
        request_id=api.new_id(),
        status=400,
    )

    # 4. Target page has mismatched id -> 400.
    wrong_id = api.make_page("ID 不匹配")
    _commit_in_space(
        owner,
        state,
        {pid: wrong_id},
        {"page": pid, "space": space_id},
        request_id=api.new_id(),
        status=400,
    )

    # 5. Non-root child page (parent != None) -> 400.
    child = api.make_page("子页面", root_id)
    _commit_in_space(
        owner,
        state,
        {child["id"]: child},
        {"page": child["id"], "space": space_id},
        request_id=api.new_id(),
        status=400,
    )
    empty_parent = dict(api.make_page("空字符串父级"), parent="")
    _commit_in_space(
        owner,
        state,
        {empty_parent["id"]: empty_parent},
        {"page": empty_parent["id"], "space": space_id},
        request_id=api.new_id(),
        status=400,
    )

    # 6. Database record (db != None) -> 400.
    db_row = dict(api.make_page("数据库行"), db="fake_db_id")
    _commit_in_space(
        owner,
        state,
        {db_row["id"]: db_row},
        {"page": db_row["id"], "space": space_id},
        request_id=api.new_id(),
        status=400,
    )

    # 7. Pre-trashed new page -> 400.
    trashed = dict(api.make_page("预删除页"), trash=123)
    _commit_in_space(
        owner,
        state,
        {trashed["id"]: trashed},
        {"page": trashed["id"], "space": space_id},
        request_id=api.new_id(),
        status=400,
    )

    assert _db_counters(site) == before


def test_create_in_space_atomic_rollback_and_secondary_workspace_isolation(server):
    app, owner, site = server
    editor = add(app, owner, "rb_editor")
    editor_id = post(editor, "me")["user"]["id"]

    writable_space = post(owner, "space", name="可写空间", visibility="private")["id"]
    readonly_space = post(owner, "space", name="只读空间", visibility="private")["id"]
    post(owner, "membership", id=writable_space, user=editor_id, role=4)
    post(owner, "membership", id=readonly_space, user=editor_id, role=1)

    # Share owner's home read-only with editor so we can trigger a mid-commit 403 on another page.
    owner_home = post(owner, "sync")["doc"]["home"]
    post(owner, "grant", page=owner_home, target=editor_id, role=1)

    state = post(editor, "sync")
    editor_home = next(pid for pid, own in state["owners"].items() if own)
    assert editor_home != owner_home
    before = _db_counters(site)

    # Direction A: valid edit to editor_home + unauthorized createInSpace -> ENTIRE tx rolls back!
    req_retry = api.new_id()
    edited_home = copy.deepcopy(state["doc"]["pages"][editor_home])
    edited_home["title"] = "不应落库的附带修改"
    p_fail_a = api.make_page("失败空间页A")
    _commit_in_space(
        editor,
        state,
        {editor_home: edited_home, p_fail_a["id"]: p_fail_a},
        {"page": p_fail_a["id"], "space": readonly_space},
        request_id=req_retry,
        status=403,
    )
    assert _db_counters(site) == before
    assert _db_page_row(site, p_fail_a["id"]) is None
    assert post(editor, "sync")["doc"]["pages"][editor_home]["title"] != "不应落库的附带修改"

    # Direction B: valid createInSpace + unauthorized edit to read-only owner_home -> ENTIRE tx rolls back!
    bad_other = copy.deepcopy(state["doc"]["pages"][owner_home])
    bad_other["title"] = "越权修改他人页"
    p_fail_b = api.make_page("失败空间页B")
    _commit_in_space(
        editor,
        state,
        {owner_home: bad_other, p_fail_b["id"]: p_fail_b},
        {"page": p_fail_b["id"], "space": writable_space},
        request_id=req_retry,
        status=403,
    )
    assert _db_counters(site) == before
    assert _db_page_row(site, p_fail_b["id"]) is None

    # Failed requests did NOT poison receipts: reusing req_retry with a valid payload succeeds cleanly!
    p_ok = api.make_page("回滚后重试成功页")
    res_ok = _commit_in_space(
        editor,
        state,
        {p_ok["id"]: p_ok},
        {"page": p_ok["id"], "space": writable_space},
        request_id=req_retry,
        status=200,
    )
    assert res_ok["areas"][p_ok["id"]] == writable_space
    assert _db_page_row(site, p_ok["id"])["space"] == writable_space

    # Secondary workspace (/w/<wid>/api/team): isolated spaces & atomic createInSpace work identically.
    ws_id = post(owner, "workspace-create", name="子工作区", icon="🧪")["id"]
    ws_path = f"/w/{ws_id}"
    ws_space = post(owner, "space", path=ws_path, name="子空间团队", visibility="private")["id"]
    ws_state = post(owner, "sync", path=ws_path)

    # Primary space ID must NOT be accepted inside secondary workspace!
    p_cross = api.make_page("跨工作区越界页")
    _commit_in_space(
        owner,
        ws_state,
        {p_cross["id"]: p_cross},
        {"page": p_cross["id"], "space": writable_space},
        request_id=api.new_id(),
        path=ws_path,
        status=403,
    )
    assert p_cross["id"] not in post(owner, "sync", path=ws_path)["doc"]["pages"]

    # Valid secondary workspace space succeeds atomically.
    p_ws = api.make_page("子工作区团队页")
    ws_res = _commit_in_space(
        owner,
        ws_state,
        {p_ws["id"]: p_ws},
        {"page": p_ws["id"], "space": ws_space},
        request_id=api.new_id(),
        path=ws_path,
        status=200,
    )
    assert ws_res["areas"][p_ws["id"]] == ws_space
    assert ws_res["full"] is False
    assert ws_res["access"] == ws_state["access"]

    # Inline AI commit path (aiWrite=True) enforces identical createInSpace checks.
    ai_state = post(editor, "sync")
    p_ai_bad = api.make_page("AI 越权空间页")
    _commit_in_space(
        editor,
        ai_state,
        {p_ai_bad["id"]: p_ai_bad},
        {"page": p_ai_bad["id"], "space": readonly_space},
        request_id=api.new_id(),
        aiWrite=True,
        status=403,
    )
    assert _db_page_row(site, p_ai_bad["id"]) is None
    p_ai_ok = api.make_page("AI 合法空间页")
    ai_res = _commit_in_space(
        editor,
        ai_state,
        {p_ai_ok["id"]: p_ai_ok},
        {"page": p_ai_ok["id"], "space": writable_space},
        request_id=api.new_id(),
        aiWrite=True,
        status=200,
    )
    assert ai_res["areas"][p_ai_ok["id"]] == writable_space
    assert _db_page_row(site, p_ai_ok["id"])["space"] == writable_space
