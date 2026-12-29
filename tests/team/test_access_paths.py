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
