"""Visit each entry separately and exercise the real write/read projection."""

from copy import deepcopy

import pytest

from conftest import add, commit, connect, post
from notebook_api import make_block, make_page
from test_policies import group_db, linked_drag_fixture
from test_workspaces import _enable_general, _open_page


def publish(owner, page, role, **scope):
    args = dict(page=page, role=role, **scope)
    preview = post(owner, "public-preview", **args)
    post(owner, "link", scopeHash=preview["scopeHash"], **args)
    return "/s/" + post(owner, "sharing", page=page)["public"]["code"]


def visit(client, path, pid=None):
    assert client.get(path + "/").status_code == 200
    mode = client.get(path + "/mode.json", params=dict(page=pid) if pid else {})
    assert mode.status_code == 200
    return mode.json()


def set_text(client, pid, path, value, expected=200):
    state = post(client, "sync", path=path)
    record = state["doc"]["pages"][pid]
    record["blocks"][0]["html"] = value
    commit(client, state, {pid: record}, path=path, status=expected)


@pytest.mark.parametrize(("member_role", "link_role"), [(4, 1), (1, 4)])
def test_account_priority_is_not_the_larger_of_member_and_link(server, member_role, link_role):
    app, owner, _ = server
    member = add(app, owner, "collaborator")
    other = add(app, owner, "other")
    uid = post(member, "me")["user"]["id"]
    page = make_page("Standalone")
    pid = page["id"]
    page["blocks"] = [make_block("text", "seed")]
    commit(owner, post(owner, "sync"), {pid: page})
    post(owner, "grant", page=pid, role=member_role, target=uid)
    path = publish(owner, pid, link_role)
    _enable_general(owner, pid)
    anon = connect(app)
    web = "/s/" + _open_page(anon, pid)["guestCode"]
    assert visit(member, path)["accountPage"] == pid
    assert visit(member, web)["accountPage"] == pid
    assert post(member, "my-access", page=pid)["role"] == member_role
    assert "guestCode" not in _open_page(member, pid)
    assert "accountPage" not in visit(other, path)
    assert post(other, "sync", path=path)["roles"][pid] == link_role
    assert pid not in post(other, "sync")["roles"]
    assert "accountPage" not in visit(anon, path)
    assert "accountPage" not in visit(anon, web)
    assert post(anon, "sync", path=web)["roles"][pid] == 1
    set_text(member, pid, "", "account", 200 if member_role == 4 else 403)
    set_text(anon, pid, path, "link", 200 if link_role == 4 else 403)
    set_text(anon, pid, web, "ordinary", 403)
    saved = post(owner, "sync")["doc"]["pages"][pid]
    assert saved["blocks"][0]["html"] == ("account" if member_role == 4 else "link")
    post(owner, "link", page=pid, role=0)
    assert anon.get(path + "/").status_code == 410
    assert post(anon, "sync", path=web)["roles"][pid] == 1
    assert post(member, "my-access", page=pid)["role"] == member_role


@pytest.mark.parametrize(("outer", "direct"), [(4, 1), (1, 4)])
def test_independent_child_and_nested_link_keep_the_selected_entry(server, outer, direct):
    app, owner, site = server
    a, unrelated = make_page("A"), make_page("Elsewhere")
    b = make_page("B", a["id"])
    aid, bid, other = a["id"], b["id"], unrelated["id"]
    a["blocks"] = [make_block("page", page=bid), make_block("link", page=other)]
    b["blocks"] = [make_block("text", "initial")]
    commit(owner, post(owner, "sync"), {aid: a, bid: b, other: unrelated})
    publish(owner, other, 4)
    b_path = publish(owner, bid, direct)
    a_path = publish(owner, aid, outer, children=True)
    _enable_general(owner, bid)
    anon = connect(app)
    visit(anon, a_path)
    visit(anon, b_path)
    a_state = post(anon, "sync", path=a_path)
    assert a_state["roles"] == {aid: outer, bid: outer}
    assert other not in str(a_state) and b_path[3:] not in str(a_state)
    assert post(anon, "sync", path=b_path)["roles"] == {bid: direct}
    child = post(owner, "sharing", page=bid)
    assert [(p["title"], p["role"], p["up"]) for p in child["paths"]] == [("A", outer, True)]
    assert a_path[3:] not in str(child)
    root = post(owner, "sharing", page=aid)
    assert [(p["title"], p["role"], p["general"]) for p in root["paths"]] == [
        ("B", direct, False), ("B", 1, True)
    ]
    assert all(p["children"] and not p["records"] and not p["ordinary"] for p in root["paths"])
    assert b_path[3:] not in str(root)
    set_text(anon, bid, a_path, "through A", 200 if outer == 4 else 403)
    set_text(anon, bid, b_path, "through B", 200 if direct == 4 else 403)
    assert post(owner, "sync")["doc"]["pages"][bid]["blocks"][0]["html"] == (
        "through A" if outer == 4 else "through B"
    )
    child_member = add(app, owner, "childreader")
    uid = post(child_member, "me")["user"]["id"]
    post(owner, "grant", page=bid, target=uid, role=1)
    mode = visit(child_member, a_path)
    assert mode.get("checkAccount") and "accountPage" not in mode
    assert visit(child_member, a_path, bid)["accountPage"] == bid
    post(owner, "inherit", page=bid, on=False)
    assert post(owner, "sharing", page=bid)["paths"] == []
    assert bid not in str(post(anon, "sync", path=a_path)["doc"])
    assert post(anon, "sync", path=b_path)["roles"] == {bid: direct}
    post(owner, "inherit", page=bid, on=True)
    post(owner, "link", page=bid, role=0)
    assert anon.get(b_path + "/").status_code == 410
    assert post(anon, "sync", path=a_path)["roles"][bid] == outer
    with site.db(True) as db:
        db.execute("UPDATE links SET expires=1 WHERE pid=?", (aid,))
    assert post(owner, "sharing", page=bid)["paths"] == []
    assert anon.get(a_path + "/").status_code == 410
    assert _open_page(anon, bid)["guestCode"]


def test_public_editor_can_clear_a_cell_but_not_trash_a_row_column_block_or_table(server):
    app, owner, _ = server
    pid, did, first, second = group_db(owner, post(owner, "me")["user"]["id"])
    path = publish(owner, pid, 4, records=True)
    guest = connect(app)
    visit(guest, path)
    state = post(guest, "sync", path=path)
    page = state["doc"]["pages"][pid]
    db = state["doc"]["dbs"][did]
    row = state["doc"]["pages"][first]
    assert not state["upload"] and not state["share"]["general"]
    commit(guest, state, {first: dict(row, trash=123)}, path=path, status=403)
    commit(guest, state, {first: None}, path=path, status=403)
    without = dict(page, blocks=[b for b in page["blocks"] if b.get("db") != did])
    commit(guest, state, {pid: without}, path=path, status=403)
    commit(guest, state, dbs={did: dict(db, trash=123)}, path=path, status=403)
    commit(guest, state, dbs={did: None}, path=path, status=403)
    for op in ("add", "rename", "remove"):
        edited = deepcopy(db)
        if op == "add":
            edited["columns"].append(dict(edited["columns"][-1], id="extra", name="Extra"))
        elif op == "rename":
            edited["columns"][-1]["name"] = "New name"
        else:
            edited["columns"].pop()
        commit(guest, state, dbs={did: edited}, path=path, status=403)
    post(guest, "grant", 403, path=path, page=pid, target="members", role=4)
    commit(guest, state, {first: dict(row, props=dict(row["props"], body=""))}, path=path)
    saved = post(owner, "sync")["doc"]
    assert not saved["pages"][first]["props"].get("body")
    assert not saved["pages"][first].get("trash") and not saved["dbs"][did].get("trash")
    assert saved["dbs"][did]["order"] == [first, second]
    assert [c["id"] for c in saved["dbs"][did]["columns"]] == [
        "title", "assignee", "confidential", "body", "media"
    ]
    assert any(b.get("db") == did for b in saved["pages"][pid]["blocks"])
    assert publish(owner, pid, 4, records=False, uploads=True) == path
    state = post(guest, "sync", path=path)
    assert state["upload"] and did not in state["doc"]["dbs"] and first not in state["roles"]
    post(owner, "rules", page=pid, db=did, rules=dict(person="assignee", onlyAssigned=True, assigned=3))
    publish(owner, pid, 4, records=True)
    state = post(guest, "sync", path=path)
    assert state["share"]["noCreate"] == [did] and first not in state["roles"]
    assert "assignee" not in str(state["share"])
    table = state["doc"]["dbs"][did]
    new = make_page("Not assigned", pid, db=did, num=3)
    commit(guest, state, {new["id"]: new}, {did: dict(table, seq=3, order=[new["id"]])},
           path=path, status=403)


def test_record_routes_are_independent_of_children_and_linked_views(server):
    owner, editor, user, host, source, did, row, _ = linked_drag_fixture(server)
    publish(owner, row, 1)
    publish(owner, host, 4, records=True, children=True)
    assert not post(owner, "sharing", page=host)["paths"]
    publish(owner, source, 4, records=True)
    _enable_general(owner, source, records=True)
    paths = post(owner, "sharing", page=row)["paths"]
    assert [(p["general"], p["role"]) for p in paths] == [(False, 4), (True, 1)]
    child, = post(owner, "sharing", page=source)["paths"]
    assert child["records"] and not child["children"] and child["ordinary"]
    post(owner, "grant", page=source, target=user, role=1)
    post(owner, "grant", page=host, target=user, role=4)
    table, = post(owner, "preview", page=host, target=user)["tables"]
    assert table["linked"] and not table["edit"] and not table["add"]
    assert not any(c["edit"] for c in table["columns"])
    post(owner, "grant", page=source, target=user, role=3)
    table, = post(owner, "preview", page=host, target=user)["tables"]
    assert table["edit"] and table["add"]
    assert post(editor, "sync")["roles"][source] == 3
    post(owner, "rules", page=source, db=did, rules=dict(columns={"body": {"default": 1}}))
    table, = post(owner, "preview", page=host, target=user)["tables"]
    assert not next(c for c in table["columns"] if c["name"] == "body")["edit"]
    current = post(owner, "sync")
    commit(owner, current, dbs={did: dict(current["doc"]["dbs"][did], locked=True)})
    table, = post(owner, "preview", page=host, target=user)["tables"]
    assert table["edit"] and not table["add"]
    current = post(owner, "sync")
    commit(owner, current, {source: dict(current["doc"]["pages"][source], locked=True)})
    table, = post(owner, "preview", page=host, target=user)["tables"]
    assert not table["edit"] and not table["add"]


def test_content_grant_is_not_public_edit_and_cannot_alter_the_schema(server):
    app, owner, _ = server
    member = add(app, owner, "contentwriter")
    user = post(member, "me")["user"]["id"]
    pid, did, first, second = group_db(owner, user)
    post(owner, "grant", page=pid, target=user, role=3)
    state = post(member, "sync")
    db = state["doc"]["dbs"][did]
    page = state["doc"]["pages"][pid]
    assert page["locked"] and pid not in state["pageLocks"]
    commit(member, state, {pid: dict(page, blocks=page["blocks"] + [make_block("text", "no")])}, status=403)
    commit(member, state, dbs={did: dict(db, columns=db["columns"][:-1])}, status=403)
    assert post(member, "my-access", page=pid)["role"] == 3
    first_row = state["doc"]["pages"][first]
    commit(member, state, {first: dict(first_row, trash=123)})
    saved = post(owner, "sync")["doc"]
    assert saved["pages"][first]["trash"] and not saved["pages"][second].get("trash")
    assert not saved["dbs"][did].get("trash")
    assert saved["pages"][pid]["blocks"] == page["blocks"]


def test_anonymous_column_and_record_locks_are_enforced_when_an_editor_link_remains_open(server):
    app, owner, _ = server
    pid, did, first, second = group_db(owner, post(owner, "me")["user"]["id"])
    post(owner, "rules", page=pid, db=did, rules=dict(columns={"body": {"default": 1}}))
    path = publish(owner, pid, 4, records=True)
    guest = connect(app)
    visit(guest, path)
    before = post(guest, "sync", path=path)
    assert "body" in before["readOnly"][did]
    row = before["doc"]["pages"][first]
    commit(guest, before, {first: dict(row, props=dict(row["props"], body=""))}, path=path, status=403)
    latest = post(owner, "sync")
    commit(owner, latest, {first: dict(latest["doc"]["pages"][first], locked=True)})
    locked = post(guest, "sync", path=path)
    row = locked["doc"]["pages"][first]
    assert locked["pageLocks"][first]
    commit(guest, locked, {first: dict(row, props=dict(row["props"], confidential=""))}, path=path, status=403)
    other = locked["doc"]["pages"][second]
    commit(guest, locked, {second: dict(other, props=dict(other["props"], confidential=""))}, path=path)
    saved = post(owner, "sync")["doc"]
    assert saved["pages"][first]["props"]["confidential"] == "保密"
    assert not saved["pages"][second]["props"].get("confidential")


def test_effective_access_preview_does_not_apply_or_replace_another_managers_grant(server):
    app, owner, _ = server
    member = add(app, owner, "writer")
    user = post(member, "me")["user"]["id"]
    pid, did, first, _ = group_db(owner, post(owner, "me")["user"]["id"])
    post(owner, "grant", page=pid, target=user, role=4)
    post(owner, "grant", page=pid, target="members", role=2)
    actual = post(owner, "preview", page=pid, target=user, proposedRole=1)
    assert (actual["role"], actual["afterRole"], actual["tables"]) == (4, 2, [])
    assert post(member, "my-access", page=pid)["role"] == 4
    post(owner, "grant", page=pid, target="members", role=3)
    post(owner, "grant", 409, page=pid, target=user, role=1, expectedAccess=actual["access"])
    assert post(member, "my-access", page=pid)["role"] == 4
    after = post(owner, "preview", page=pid, target=user, proposedRole=0)
    assert after["afterRole"] == 3
    post(owner, "grant", page=pid, target=user, role=0, expectedAccess=after["access"])
    assert post(member, "my-access", page=pid)["role"] == 3
    # Losing an explicit grant on a restricted row can also remove inherited access.
    post(owner, "rules", page=pid, db=did, rules=dict(person="assignee", onlyAssigned=True, assigned=3))
    post(owner, "grant", page=first, target=user, role=1)
    preview = post(owner, "preview", page=first, target=user, proposedRole=0)
    assert preview["role"] == 3 and preview["afterRole"] == 0
    assert post(member, "my-access", page=first)["role"] == 3


@pytest.mark.parametrize("command", ["role", "disable"])
def test_neon_orphaned_teamspace_can_be_transferred_only_by_workspace_owner(server, command):
    app, owner, _ = server
    old, peer = add(app, owner, "prior"), add(app, owner, "successor")
    old_id, peer_id = [post(c, "me")["user"]["id"] for c in (old, peer)]
    sid = post(old, "space", name="Archive", visibility="private")["id"]
    post(old, "membership", id=sid, user=peer_id, role=4)
    post(owner, "transfer-space", 403, id=sid, user=peer_id)
    post(owner, command, user=old_id, **({"kind": "guest"} if command == "role" else {"disabled": True}))
    assert any(g["id"] == sid and g["admin"] for g in post(owner, "members")["spaces"])
    post(peer, "remove-space", 403, id=sid)
    post(owner, "transfer-space", id=sid, user=peer_id)
    assert next(g for g in post(peer, "members")["spaces"] if g["id"] == sid)["owner"] == peer_id
    post(peer, "remove-space", id=sid)


def test_neon_private_location_and_inherited_guest_preview(server):
    app, owner, _ = server
    writer = add(app, owner, "writer")
    uid = post(writer, "me")["user"]["id"]
    sid = post(owner, "space", name="Archive", visibility="private")["id"]
    post(owner, "membership", id=sid, user=uid, role=4)
    root = make_page("Root")
    pid = root["id"]
    child = make_page("Child", pid)
    commit(writer, post(writer, "sync"), {pid: root, child["id"]: child})
    post(writer, "move-space", page=pid, space=sid)
    post(writer, "leave", id=sid)
    assert post(writer, "sharing", page=pid)["spaceName"] == "Archive"
    move = post(writer, "move-preview", page=pid, space="")
    post(writer, "move-space", page=pid, space="", access=move["access"])
    assert not post(writer, "sharing", page=pid)["space"]
    guest = add(app, writer, "reader", "guest", page=pid, role=1)
    reader = post(guest, "me")["user"]["id"]
    post(guest, "request", page=child["id"], edit=True)
    assert post(writer, "preview", page=child["id"], target=reader)["role"] == 1
    unrelated = make_page("Unshared")
    commit(writer, post(writer, "sync"), {unrelated["id"]: unrelated})
    post(writer, "preview", 403, page=unrelated["id"], target=reader)


def test_neon_unrestricted_columns_are_removable(server):
    _, owner, _ = server
    pid, did, *_ = group_db(owner, post(owner, "me")["user"]["id"])
    for role in (1, 4):
        rules = dict(columns={"media": {"default": role, "grants": {}}, "body": {"default": 4}})
        post(owner, "rules", page=pid, db=did, rules=rules)
        state = post(owner, "sync")
        db = state["doc"]["dbs"][did]
        db["columns"] = [c for c in db["columns"] if c["id"] != "media"]
        commit(owner, state, dbs={did: db}, status=409 if role == 1 else 200)


def test_neon_stale_edit_cannot_silently_merge_into_trash(server):
    _, owner, _ = server
    page = make_page("Draft")
    pid = page["id"]
    commit(owner, post(owner, "sync"), {pid: page})
    snap = post(owner, "sync")
    commit(owner, snap, {pid: dict(page, trash=123)})
    commit(owner, snap, {pid: dict(page, title="Offline")}, status=409)
    assert post(owner, "sync")["doc"]["pages"][pid]["title"] == "Draft"


def test_neon_preserve_hidden_sidebar_items_on_other_edits(server):
    app, owner, _ = server
    member = add(app, owner, "sidebar")
    uid = post(member, "me")["user"]["id"]
    pid, did, *_ = group_db(owner, uid)
    block = next(b for b in post(owner, "sync")["doc"]["pages"][pid]["blocks"] if b.get("db") == did)
    key = f'view:{pid}:{block["id"]}:{block["views"][0]["id"]}'
    tab = dict(id="home", name="Home", shortcuts=["page:" + pid], sections=[key], options={key: {"limit": 5}})
    rule = dict(id="r", name="Reports", scope="tree", parent=pid, days=0, term="", files="any", favorite=False)
    post(owner, "grant", page=pid, target=uid, role=1)
    post(member, "sidebar-save", version=0, tabs=[tab], collections=[rule])
    post(owner, "grant", page=pid, target=uid, role=0)
    projected = post(member, "sync")["sidebar"]
    assert pid not in str(projected)
    projected["tabs"][0]["name"] = "Renamed"
    result = post(member, "sidebar-save", **projected)
    assert pid not in str(result)
    post(owner, "grant", page=pid, target=uid, role=1)
    restored = post(member, "sync")["sidebar"]
    assert restored["collections"] == [rule]
    tab = restored["tabs"][0]
    assert tab["name"] == "Renamed" and tab["shortcuts"] == ["page:" + pid]
    assert tab["sections"] == [key] and tab["options"][key]["limit"] == 5


def test_neon_table_and_edited_comment_mentions(server):
    app, owner, _ = server
    reader = add(app, owner, "reader")
    uid = post(reader, "me")["user"]["id"]
    root = make_page("Table")
    pid = root["id"]
    commit(owner, post(owner, "sync"), {pid: root})
    post(owner, "grant", page=pid, target=uid, role=2)
    html = f'<span data-person="{uid}" class="bl-user-mention">@reader</span>'
    root["blocks"] = [make_block("table", cells=[[html]], widths=[200])]
    commit(owner, post(owner, "sync"), {pid: root})
    def notices():
        return [r for r in post(reader, "feed")["inbox"] if r["kind"] == "mention"]
    assert len(notices()) == 1
    cid = post(owner, "comment", page=pid, body="check")["id"]
    post(owner, "edit-comment", page=pid, id=cid, body="check @reader")
    post(owner, "edit-comment", page=pid, id=cid, body="please check @reader")
    assert len(notices()) == 2


def test_neon_public_page_owner_actions_hidden_ancestors_and_transfer(server):
    app, owner, _ = server
    peer = add(app, owner, "helper")
    uid = post(peer, "me")["user"]["id"]
    post(owner, "role", user=uid, kind="admin")
    root = make_page("parent")
    pid = root["id"]
    child = make_page("child", pid)
    cid = child["id"]
    commit(owner, post(owner, "sync"), {pid: root, cid: child})
    for page in (pid, cid):
        post(owner, "grant", page=page, target=uid, role=5)
    publish(owner, cid, 1)
    assert not next(x for x in post(peer, "public-links")["links"] if x["page"] == cid)["canManage"]
    commit(owner, post(owner, "sync"), {pid: dict(root, trash=123)})
    assert all(x["page"] != cid for x in post(owner, "public-links")["links"])
    commit(owner, post(owner, "sync"), {pid: root})
    post(owner, "transfer", page=pid, target=uid)
    for page in (pid, cid):
        sharing = post(peer, "sharing", page=page)
        assert sharing["owner"] == uid and uid not in sharing["grants"] and uid not in sharing["requests"]


def test_neon_space_requests_expire_when_eligibility_changes(server):
    app, owner, _ = server
    first, second, third = [add(app, owner, name) for name in ("first", "second", "third")]
    sid = post(owner, "space", name="Review", visibility="closed")["id"]
    for user in (first, second, third):
        post(user, "request-space", id=sid)
    post(owner, "disable", user=post(first, "me")["user"]["id"], disabled=True)
    post(owner, "role", user=post(second, "me")["user"]["id"], kind="guest")
    requests = lambda: next(s for s in post(owner, "members")["spaces"] if s["id"] == sid)["requests"]
    assert requests() == [post(third, "me")["user"]["id"]]
    for visibility in ("open", "closed"):
        post(owner, "space", id=sid, name="Review", visibility=visibility)
        assert not requests()


def test_neon_hidden_views_still_count_towards_pin_limit(server):
    app, owner, _ = server
    peer = add(app, owner, "pin.reader")
    uid = post(peer, "me")["user"]["id"]
    hidden = post(owner, "sync")["doc"]["home"]
    other = post(peer, "sync")["doc"]["home"]
    post(owner, "grant", page=hidden, target=uid, role=1)
    tab = dict(id="home", name="Home", sections=[f"view:{hidden}:db:one"], shortcuts=[])
    post(peer, "sidebar-save", version=0, tabs=[tab])
    post(owner, "grant", page=hidden, target=uid, role=0)
    choices = [f"view:{other}:db:v{i}" for i in range(3)]
    post(peer, "sidebar-save", 422, version=1, tabs=[dict(tab, sections=choices)])
    saved = post(peer, "sidebar-save", version=1, tabs=[dict(tab, sections=choices[:2])])
    assert saved["tabs"][0]["sections"] == choices[:2]
    post(owner, "grant", page=hidden, target=uid, role=1)
    layout = post(peer, "sync")["sidebar"]
    assert len(layout["tabs"][0]["sections"]) == 3
    layout["tabs"][0]["name"] = "Renamed"
    post(peer, "sidebar-save", **layout)


def test_page_lock_prevents_record_creation_for_content_editors_and_public_forms(server):
    app, owner, _ = server
    member = add(app, owner, "contenteditor")
    uid = post(member, "me")["user"]["id"]
    host, did, *_ = group_db(owner, uid)
    post(owner, "grant", page=host, target=uid, role=3)
    path = publish(owner, host, 4, records=True)
    guest = connect(app)
    visit(guest, path)
    state = post(owner, "sync")
    commit(owner, state, {host: dict(state["doc"]["pages"][host], locked=True)})
    for client, prefix in [(member, ""), (guest, path)]:
        state = post(client, "sync", path=prefix)
        assert state["pageLocks"][host]
        db = state["doc"]["dbs"][did]
        record = make_page("New row", host, db=did, num=3)
        db["seq"] += 1
        db["order"].append(record["id"])
        result = commit(client, state, {record["id"]: record}, {did: db}, path=prefix, status=403)
        assert "锁定" in result["error"]
    assert post(owner, "sync")["doc"]["dbs"][did]["seq"] == 2


def test_restoring_a_member_recovers_only_still_owned_spaces_and_groups(server):
    app, owner, _ = server
    member = add(app, owner, "creator")
    uid = post(member, "me")["user"]["id"]
    owned = [post(member, "space", name=kind, kind=kind)["id"] for kind in ("space", "group")]
    extra = post(owner, "space", name="Other")["id"]
    post(owner, "membership", user=uid, id=extra, role=4)
    post(owner, "role", user=uid, kind="guest")
    post(owner, "role", user=uid, kind="member")
    restored = post(member, "members")["spaces"]
    assert {s["id"] for s in restored} == set(owned)
    assert all(s["users"][uid] == 5 for s in restored)


def test_transfer_respects_parent_access_and_retires_subtree_and_space_invitations(server):
    app, owner, site = server
    peer = add(app, owner, "successor")
    uid = post(peer, "me")["user"]["id"]
    root = make_page("Private")
    child = make_page("Child", root["id"])
    root["blocks"] = [make_block("page", page=child["id"])]
    commit(owner, post(owner, "sync"), {p["id"]: p for p in (root, child)})
    for p in (root, child):
        post(owner, "invite", kind="guest", page=p["id"])
    post(owner, "transfer", 422, page=child["id"], target=uid)
    assert post(owner, "sharing", page=child["id"])["owner"] != uid
    post(owner, "transfer", page=root["id"], target=uid)
    sid = post(owner, "space", name="Transfer")["id"]
    post(owner, "membership", id=sid, user=uid, role=4)
    post(owner, "invite", kind="member", team=sid)
    post(owner, "transfer-space", id=sid, user=uid)
    with site.db() as db:
        assert not db.execute("SELECT 1 FROM invites").fetchone()


def test_enabling_an_already_active_user_preserves_connections_and_invitations(server):
    app, owner, site = server
    editor = add(app, owner, "enabled")
    data = post(editor, "sync")
    uid = data["user"]["id"]
    post(editor, "api-create", name="Retained", write=False)
    post(editor, "invite", kind="guest", page=data["doc"]["home"])
    post(owner, "disable", user=uid, disabled=False)
    assert post(editor, "me")["user"]["id"] == uid
    with site.db() as db:
        assert db.execute("SELECT 1 FROM apikeys WHERE user=?", (uid,)).fetchone()
        assert db.execute("SELECT 1 FROM invites WHERE creator=?", (uid,)).fetchone()
    post(owner, "disable", user=uid, disabled=True)
    with site.db() as db:
        assert not db.execute("SELECT 1 FROM apikeys WHERE user=?", (uid,)).fetchone()
        assert not db.execute("SELECT 1 FROM invites WHERE creator=?", (uid,)).fetchone()


def test_column_rules_reject_disabled_users_and_allow_active_guests(server):
    app, owner, _ = server
    creator = add(app, owner, "dbowner")
    peer = add(app, owner, "inactivepeer")
    peer_id = post(peer, "me")["user"]["id"]
    host, did, *_ = group_db(owner, peer_id)

    # Active user can be granted, then disabled; unchanged grants survive unrelated edits,
    # while new or altered grants for disabled accounts are rejected and removal works.
    post(owner, "rules", page=host, db=did, rules=dict(columns={"body": {"default": 1, "grants": {peer_id: 4}}}))
    post(owner, "disable", user=peer_id, disabled=True)
    post(owner, "rules", 403, page=host, db=did, rules=dict(columns={"body": {"default": 1, "grants": {peer_id: 1}}}))
    post(owner, "rules", page=host, db=did, rules=dict(columns={"body": {"default": 0, "grants": {peer_id: 4}}}))
    post(owner, "rules", page=host, db=did, rules=dict(columns={"body": {"default": 1, "grants": {}}}))
    post(owner, "rules", 403, page=host, db=did, rules=dict(columns={"body": {"default": 1, "grants": {peer_id: 4}}}))

    # A non-admin database owner sees active shared guests (direct and inherited) and can grant column rules.
    parent = make_page("Shared parent")
    sub_host, sub_did, *_ = group_db(creator, post(creator, "me")["user"]["id"])
    state = post(creator, "sync")
    child = state["doc"]["pages"][sub_host]
    child["parent"] = parent["id"]
    parent["blocks"] = [make_block("page", page=sub_host)]
    commit(creator, state, {parent["id"]: parent, sub_host: child})
    direct_guest = add(app, creator, "directguest", kind="guest", page=sub_host, role=4)
    inherited_guest = add(app, creator, "parentguest", kind="guest", page=parent["id"], role=4)
    dg_id = post(direct_guest, "me")["user"]["id"]
    ig_id = post(inherited_guest, "me")["user"]["id"]
    listed = {p["id"] for p in post(creator, "sharing", page=sub_host)["people"]}
    assert dg_id in listed and ig_id in listed and peer_id not in listed
    post(creator, "rules", page=sub_host, db=sub_did, rules=dict(
        columns={"body": {"default": 1, "grants": {dg_id: 4, ig_id: 4}}}
    ))
    assert post(creator, "sync")["rules"][sub_did]["columns"]["body"]["grants"] == {dg_id: 4, ig_id: 4}
