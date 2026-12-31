import pytest
from conftest import PW, add, commit, connect, post, public
from native import TestClient

import notebook_api as api


def test_login_and_single_invitation(server):
    app, c, site = server
    assert c.get("/api/state").status_code == 404
    post(c, "setup", 409, username="foo", password=PW)
    g = connect(app)
    post(g, "sync", 401)
    post(g, "login", 401, username="owner", password="wrong")
    post(g, "join", 410, username="anna", password=PW, invite="fake")
    code = post(c, "invite", kind="member")["code"]
    post(g, "join", username="anna", password=PW, invite=code)
    post(c, "join", 410, username="other", password=PW, invite=code)
    a = post(c, "sync")
    b = post(g, "sync")
    assert not a["doc"]["pages"].keys() & b["doc"]["pages"].keys()
    pid = a["doc"]["home"]
    post(g, "history", 403, page=pid)
    post(g, "history", 403, page=pid, latest=True)
    post(g, "invite", 403, kind="member")
    post(c, "disable", user=b["user"]["id"], disabled=True)
    post(g, "sync", 401)
    post(g, "login", 401, username="anna", password=PW)


def test_guest_and_revoke(server):
    app, c, _ = server
    a = post(c, "sync")
    pid = a["doc"]["home"]
    g = add(app, c, "reader", "guest", pid, 2)
    b = post(g, "sync")
    assert list(b["doc"]["pages"]) == [pid] and b["doc"]["pages"][pid]["locked"]
    post(g, "link", 403, page=pid, role=4)
    b["doc"]["pages"][pid]["title"] = "guest"
    commit(g, b, b["doc"]["pages"], status=403)
    post(g, "comment", page=pid, body="good")
    assert post(c, "feed")["inbox"][0]["msg"] == "good"
    post(c, "grant", page=pid, target=b["user"]["id"], role=0)
    assert not post(g, "sync")["doc"]["pages"]
    post(g, "discussion", 403, page=pid)


def test_public_isolation(server):
    app, c, _ = server
    a = post(c, "sync")
    pid = a["doc"]["home"]
    secret = api.make_page("private", pid, markdown="must not leak")
    page = a["doc"]["pages"][pid]
    page["blocks"].append(api.make_block("page", page=secret["id"]))
    commit(c, a, {pid: page, secret["id"]: secret})
    g, path, b = public(app, c, pid)
    assert "private" not in str(b) and secret["id"] not in str(b)
    p = b["doc"]["pages"][pid]
    p["blocks"][0]["html"] = "new"
    commit(g, b, {pid: p}, path=path)
    updated = post(c, "sync")["doc"]["pages"][pid]
    assert updated["blocks"][0]["html"] == "new"
    assert updated["blocks"][-1]["page"] == secret["id"]
    commit(g, b, {secret["id"]: secret}, path=path, status=403)
    post(g, "history", 403, path, page=pid)
    post(g, "api-create", 403, path, name="test")
    post(g, "sync", 401)
    post(c, "link", page=pid, role=1)
    p["title"] = "no"
    commit(g, b, {pid: p}, path=path, status=403)
    post(c, "link", page=pid, role=0)
    post(g, "sync", 410, path)
    assert g.get(path + "/").status_code == 410


def test_public_share_hands_off_only_to_an_account_with_page_access(server):
    app, owner, _ = server
    state = post(owner, "sync")
    pid = state["doc"]["home"]
    child = api.make_page("Shared child", pid)
    unrelated = api.make_page("Unrelated page")
    parent = state["doc"]["pages"][pid]
    parent["blocks"].append(api.make_block("page", page=child["id"]))
    commit(owner, state, {pid: parent, child["id"]: child, unrelated["id"]: unrelated})
    anonymous, path, _ = public(app, owner, pid, children=True)
    member = add(app, owner, "qa-reader")
    uid = post(member, "me")["user"]["id"]

    def mode(client, base="", **params):
        res = client.get(base + "/mode.json", params=params)
        assert res.status_code == 200
        return res.json()

    assert "accountPage" not in mode(anonymous, path)
    assert mode(anonymous, page=pid).get("pageAccess") is None
    assert member.get(path + "/").status_code == 200
    assert "accountPage" not in mode(member, path)
    assert mode(member, page=pid)["pageAccess"] is False
    post(owner, "grant", page=pid, target=uid, role=1)
    resolved = mode(member, path)
    assert resolved["accountPage"] == pid and resolved["actor"]["kind"] == "anonymous"
    assert mode(member, path, page=child["id"])["accountPage"] == child["id"]
    assert mode(member, page=child["id"])["pageAccess"] is True
    assert owner.get(path + "/").status_code == 200
    assert "accountPage" not in mode(owner, path, page=unrelated["id"])
    assert post(member, "sync", path=path)["public"] is True
    post(owner, "grant", page=pid, target=uid, role=0)
    assert "accountPage" not in mode(member, path)
    assert mode(member, page=pid)["pageAccess"] is False


def test_block_last_edit_ignores_later_changes_to_the_page(server):
    app, owner, _ = server
    state = post(owner, "sync")
    pid = state["doc"]["home"]
    page = state["doc"]["pages"][pid]
    block = page["blocks"][0]
    initial = post(owner, "history", page=pid, latest=True)["history"][0]
    untouched = page["blocks"][1]["id"]
    first = post(owner, "history", page=pid, block=untouched)["edit"]
    assert first["stamp"] == initial["stamp"] and first["name"] == initial["name"]
    block["html"] = "Block edit"
    state = commit(owner, state, {pid: page})
    latest = post(owner, "history", page=pid, latest=True)["history"][0]

    page["title"] = "Later page title"
    state = commit(owner, state, {pid: page})
    edit = post(owner, "history", page=pid, block=block["id"])["edit"]
    assert edit == {
        "name": latest["name"],
        "stamp": latest["stamp"],
        "pageRev": state["versions"]["pages"][pid],
    }
    assert post(owner, "history", page=pid, block="not-present")["edit"] is None
    assert post(owner, "history", page=pid, block=untouched)["edit"] == dict(
        first, pageRev=state["versions"]["pages"][pid]
    )
    guest = add(app, owner, "block-reviewer", "guest", pid, 2)
    post(guest, "history", 403, page=pid, block=block["id"])


def test_guest_upload_switch_and_ranges(server):
    app, c, _ = server
    a = post(c, "sync")
    pid = a["doc"]["home"]
    g, path, b = public(app, c, pid)
    assert g.post(path + "/api/assets", content=b"test").status_code == 403
    asset = c.post("/api/assets", content=b"test", headers={"Content-Type": "video/mp4"}).json()["id"]
    target = path + "/api/assets/" + asset
    assert g.get(target).status_code == 404
    block = api.make_block("video", media={"asset": asset, "mime": "video/mp4"})
    p = b["doc"]["pages"][pid]
    p["blocks"].append(block)
    commit(g, b, {pid: p}, path=path, status=403)
    commit(c, a, {pid: p})
    r = g.get(target, headers={"Range": "bytes=1-2"})
    assert r.status_code == 206 and r.content == b"es"
    post(c, "link", page=pid, role=4, uploads=True)
    assert g.post(path + "/api/assets", content=b"abc").status_code == 200
    post(c, "link", page=pid, role=4, rotate=True)
    assert g.get(target).status_code in (401, 410)


def test_concurrent(server):
    app, c, _ = server
    a = post(c, "sync")
    pid = a["doc"]["home"]
    g, path, b = public(app, c, pid)
    pa = a["doc"]["pages"][pid]
    pb = b["doc"]["pages"][pid]
    body = pa["blocks"][0]["html"]
    pa["blocks"][0]["html"] = "🌱" + body
    pb["blocks"][0]["html"] = body + "🍐"
    commit(c, a, {pid: pa})
    commit(g, b, {pid: pb}, path=path)
    result = post(c, "sync")["doc"]["pages"][pid]
    assert result["blocks"][0]["html"] == "🌱" + body + "🍐"
    rows = post(c, "history", page=pid)["history"]
    assert len(rows) == 3
    assert post(c, "history", page=pid, latest=True)["history"] == rows[:1]
    assert post(c, "history", page=pid, rev=rows[-1]["rev"])["history"]["blocks"][0]["html"] == body


def test_suggest_reply_notify(server):
    app, c, _ = server
    a = post(c, "sync")
    pid = a["doc"]["home"]
    g = add(app, c, "reviewer", "guest", pid, 2)
    block = a["doc"]["pages"][pid]["blocks"][0]
    op = post(
        g,
        "comment",
        page=pid,
        block=block["id"],
        body="@owner 请查看",
        quote="第一条",
        replacement="下一条",
    )
    post(g, "review", 403, page=pid, id=op["id"], accept=True)
    post(c, "reaction", page=pid, id=op["id"], emoji="👍")
    post(c, "comment", page=pid, parent=op["id"], body="收到")
    post(c, "review", page=pid, id=op["id"], accept=True)
    assert len(post(g, "feed")["inbox"]) == 2
    assert "下一条" in post(c, "sync")["doc"]["pages"][pid]["blocks"][0]["html"]
    post(c, "review", 409, page=pid, id=op["id"], accept=True)


def test_scoped_mcp(server):
    app, c, _ = server
    a = post(c, "sync")
    member = add(app, c, "two")
    token = post(member, "api-create", name="test", write=True)["token"]
    tool = TestClient(app, headers={"Authorization": "Bearer " + token, "X-Boundless": "1"})

    def call(name, **kwargs):
        return tool.post("/api/v1/tools/" + name, json=kwargs)

    assert call("get_page", page_id=a["doc"]["home"]).status_code == 404
    assert call("create_page", title="first", dry_run=True).status_code == 200
    assert len(post(member, "sync")["doc"]["pages"]) == 1
    resp = call("create_page", title="first", request_id="testing001")
    assert resp.status_code == 200, resp.text
    assert len(post(member, "sync")["doc"]["pages"]) == 2
    key = post(member, "api-list")["keys"][0]["id"]
    post(member, "api-delete", id=key)
    assert call("list_pages").status_code == 401


def test_block_deletion_rechecks_inbound_references_outside_user_scope(server):
    app, c, _ = server
    state = post(c, "sync")
    root = state["doc"]["pages"][state["doc"]["home"]]
    children = [api.make_page("Child", root["id"]) for _ in range(3)]
    root["blocks"] = [
        api.make_block("toggle", "Group", closed=True),
        *(api.make_block("page", page=b["id"], depth=1) for b in children),
    ]
    commit(c, state, {root["id"]: root, **{b["id"]: b for b in children}})
    peer = add(app, c, "reader")
    peer_id = post(peer, "me")["user"]["id"]
    post(c, "grant", page=children[0]["id"], target=peer_id, role=1)
    other = post(peer, "sync")
    hidden = api.make_page("Other workspace page")
    hidden["blocks"] = [api.make_block("link", page=children[0]["id"])]
    commit(peer, other, {hidden["id"]: hidden})
    post(c, "grant", page=children[0]["id"], target=peer_id, role=0)
    state = post(c, "sync")
    assert hidden["id"] not in state["doc"]["pages"]
    root["blocks"] = [api.make_block("text", '<a href="#/' + children[1]["id"] + '">entry</a>')]
    commit(c, state, {root["id"]: root, **{b["id"]: {**b, "trash": 123} for b in children}})
    result = post(c, "sync")["doc"]["pages"]
    assert [bool(result[b["id"]].get("trash")) for b in children] == [False, False, True]
    assert [result[b["id"]].get("parent") for b in children] == [None, None, root["id"]]


@pytest.mark.parametrize(
    "visible,private",
    [("view", "view"), ("record", "mention"), ("view", "relation"), ("view", None)],
)
def test_last_database_reference_rechecks_private_pages(server, visible, private):
    """A linked view may disappear in a later commit than the source block."""
    app, owner, _ = server
    state = post(owner, "sync")
    doc = state["doc"]
    host = doc["pages"][doc["home"]]
    pid = host["id"]
    host["blocks"] = [api.make_block("toggle", "Source group", closed=True)]
    did = api.write_note(doc, "create_database", {"title": "Tasks", "page_id": pid}, None)["database_id"]
    source = host["blocks"][-1]
    source["depth"] = 1
    tail = api.make_block("text", "Keep this sibling")
    host["blocks"].append(tail)
    row = api.write_note(doc, "create_record", {"database_id": did, "title": "Parent"}, None)["id"]
    sub = api.write_note(
        doc, "create_record", {"database_id": did, "title": "Child", "parent_record_id": row}, None
    )["id"]
    template = api.make_page("Template", pid, db=did, template=True)
    doc["pages"][template["id"]] = template
    doc["dbs"][did].update(templates=[template["id"]], default=template["id"])
    records = [row, sub, template["id"]]

    def linked():
        view = dict(source["views"][0], id=api.new_id())
        return api.make_block("database", db=did, linked=True, views=[view])

    beta = api.make_page("Beta")
    beta["blocks"] = [linked() if visible == "view" else api.make_block("link", page=sub)]
    doc["pages"][beta["id"]] = beta
    commit(owner, state, doc["pages"], doc["dbs"])

    # The owner deletes the group, leaving Beta as the only visible entry point.
    state = post(owner, "sync")
    commit(owner, state, {pid: dict(state["doc"]["pages"][pid], blocks=[tail])})
    state = post(owner, "sync")
    assert state["doc"]["pages"][pid]["blocks"] == [tail]
    assert not state["doc"]["dbs"][did].get("trash")
    assert state["doc"]["pages"][beta["id"]]["blocks"] == beta["blocks"]

    if private:
        peer = add(app, owner, "private-reader")
        post(owner, "grant", page=pid, target=post(peer, "me")["user"]["id"], role=1)
        other = post(peer, "sync")
        assert other["dbRoles"][did] == 1 and sub in other["doc"]["pages"]
        gamma = api.make_page("Private Gamma")
        gid = gamma["id"]
        other["doc"]["pages"][gid] = gamma
        tables = {}
        if private == "relation":
            spec = {
                "title": "Projects",
                "page_id": gid,
                "columns": [{"name": "Task", "type": "relation", "target": did}],
            }
            ref = api.write_note(other["doc"], "create_database", spec, None)["database_id"]
            tables[ref] = other["doc"]["dbs"][ref]
        else:
            gamma["blocks"] = [
                linked() if private == "view" else api.make_block("text", f'<a href="#/{sub}">child</a>')
            ]
        commit(peer, other, {gid: gamma}, tables)

    def remove_beta(stamp):
        current = post(owner, "sync")
        current_doc = current["doc"]
        if private:
            assert gid not in current_doc["pages"]
        # The client can only propose a cascade for the last reference it sees.
        removed = {"block": dict(source, depth=0), "index": 1, "rows": records}
        trash = dict(current_doc["dbs"][did], trash=stamp, removed=removed)
        pages = {k: dict(current_doc["pages"][k], trash=stamp) for k in records}
        pages[beta["id"]] = dict(current_doc["pages"][beta["id"]], blocks=[api.make_block()])
        reply = commit(owner, current, pages, {did: trash})
        if private:
            assert gid not in str(reply)
        result = post(owner, "sync")
        refreshed = result["doc"]
        assert refreshed["pages"][pid]["blocks"] == [tail]
        assert refreshed["pages"][beta["id"]]["blocks"] == pages[beta["id"]]["blocks"]
        assert refreshed["pages"][sub]["parent"] == row
        assert refreshed["pages"][template["id"]]["template"]
        return result

    if private:
        saved = remove_beta(123)
        kept = saved["doc"]
        assert not kept["dbs"][did].get("trash") and "removed" not in kept["dbs"][did]
        assert all(not kept["pages"][k].get("trash") for k in records)
        other = post(peer, "sync")
        assert other["doc"]["pages"][gid]["blocks"] == gamma["blocks"]
        assert other["doc"]["pages"][sub]["parent"] == row
        assert not other["doc"]["dbs"][did].get("trash")
        # Put Beta back, then remove the private reference. Viewing Alpha does not grant deletion rights.
        commit(owner, saved, {beta["id"]: beta})
        other = post(peer, "sync")
        commit(peer, other, {}, {did: dict(other["doc"]["dbs"][did], trash=234)}, status=403)
        if private == "relation":
            table = other["doc"]["dbs"][ref]
            assert table["columns"][-1]["target"] == did
            commit(peer, other, {}, {ref: dict(table, columns=table["columns"][:1])})
        else:
            commit(peer, other, {gid: dict(other["doc"]["pages"][gid], blocks=[api.make_block()])})
        assert not post(owner, "sync")["doc"]["dbs"][did].get("trash")

    gone = remove_beta(345)["doc"]
    assert gone["dbs"][did]["trash"] == 345
    assert gone["dbs"][did]["removed"]["rows"] == records
    assert all(gone["pages"][k]["trash"] == 345 for k in records)


def test_remove_tree_keeps_referenced_pages_and_database_records():
    doc = api.new_doc()
    root = api.make_page("root")
    other = api.make_page("other")
    child = api.make_page("child", root["id"])
    doc["pages"] = {p["id"]: p for p in (root, other, child)}
    toggle = api.make_block("toggle", "parent", closed=True)
    root["blocks"] = [
        toggle,
        api.make_block("toggle", "inner", depth=1),
        api.make_block("page", page=child["id"], depth=2),
    ]
    created = api.write_note(doc, "create_database", {"title": "table", "page_id": root["id"]}, None)
    source = root["blocks"][-1]
    source["depth"] = 1
    did = created["database_id"]
    row = api.write_note(doc, "create_record", {"database_id": did, "title": "row"}, None)
    root["blocks"].append(api.make_block("text", "end"))
    other["blocks"] = [
        api.make_block("table", cells=[['<a data-ref="' + child["id"] + '">link</a>']]),
        dict(source, linked=True, id=api.new_id()),
    ]
    import copy

    no_refs = copy.deepcopy(doc)
    no_refs["pages"][other["id"]]["blocks"] = []
    args = {"page_id": root["id"], "block_id": toggle["id"]}
    assert api.write_note(doc, "remove_block", args, None)["removed_blocks"] == 4
    assert len(root["blocks"]) == 1 and root["blocks"][0]["html"] == "end"
    assert (
        not child.get("trash")
        and child["parent"] is None
        and not doc["dbs"][did].get("trash")
        and not doc["pages"][row["id"]].get("trash")
    )
    api.write_note(no_refs, "remove_block", args, None)
    assert no_refs["pages"][child["id"]]["trash"]
    assert no_refs["pages"][child["id"]]["parent"] == root["id"]
    assert no_refs["dbs"][did]["trash"] == no_refs["pages"][row["id"]]["trash"]


def test_mcp_nested_delete_preview_commit_and_recover(server):
    from test_tool_policy import connect as tool_client

    app, c, site = server
    state = post(c, "sync")
    pid = state["doc"]["home"]
    page = state["doc"]["pages"][pid]
    child = api.make_page("Sole", pid)
    toggle = api.make_block("toggle", "Nested", closed=True, depth=1)
    page["blocks"] = [
        api.make_block("h2", "Above"),
        toggle,
        api.make_block("page", page=child["id"], depth=2),
        api.make_block("text", "inside", depth=3),
        api.make_block("text", "below"),
    ]
    commit(c, state, {pid: page, child["id"]: child})
    before = post(c, "sync")
    args = {"page_id": pid, "block_id": toggle["id"], "if_revision": before["rev"]}
    tool = tool_client(app, c, ("read", "delete", "update"), all=True)
    assert tool("remove_block", dry_run=True, **args)["preview"]["removed_blocks"] == 3
    assert post(c, "sync")["doc"]["pages"][pid]["blocks"] == page["blocks"]
    assert tool("remove_block", **args)["removed_blocks"] == 3
    after = post(c, "sync")
    assert after["doc"]["pages"][child["id"]]["trash"]
    assert after["doc"]["pages"][pid]["blocks"] == [page["blocks"][0], page["blocks"][-1]]
    assert post(c, "history", page=pid, rev=before["rev"])["history"]["blocks"] == page["blocks"]


def test_safe_view_chart_value():
    from team.workspace import safe_view
    view = {"id": "v1", "layout": "chart", "group": "c_pub", "subGroup": "c_secret", "chartValue": "c_secret", "chartAgg": "avg", "widths": {"c_secret": 120}}
    safe_view(view, {"c_secret"})
    assert "chartValue" not in view
    assert "chartAgg" not in view
    assert "subGroup" not in view
    assert view["group"] == "c_pub"
    assert view["widths"] == {}


def test_iter9_comment_mentions_boundaries_delete_cleanup_and_pageless_agent_inbox(server):
    import re
    from team.social import notify

    app, c, site = server
    al = add(app, c, "al")
    alice = add(app, c, "alice")
    # Set display names to Al and Alice to test prefix collision
    post(al, "profile", name="Al")
    post(alice, "profile", name="Alice")

    sync = post(c, "sync")
    pid = sync["doc"]["home"]
    post(c, "grant", page=pid, target="members", role=4)

    # Mentioning @Alice and writing an email test@Al.com must NOT falsely notify Al
    post(c, "comment", page=pid, body="请 @Alice 看看这个方案，顺便联系 test@Al.com")
    al_feed = post(al, "feed")["inbox"]
    alice_feed = post(alice, "feed")["inbox"]
    assert not any(n["kind"] == "mention" for n in al_feed)
    assert any(n["kind"] == "mention" for n in alice_feed)

    # Soft-deleting an anchored root comment cleans anchors; hard-deleting cleans inbox rows too
    bid = sync["doc"]["pages"][pid]["blocks"][0]["id"]
    plain = re.sub("<[^>]+>", "", sync["doc"]["pages"][pid]["blocks"][0]["html"])
    q = plain[:4]
    cid = post(alice, "comment", page=pid, block=bid, quote=q, body="批注 @Al")["id"]
    post(al, "comment", page=pid, parent=cid, body="收到")
    post(alice, "delete-comment", page=pid, id=cid)
    root = next(i for i in post(alice, "discussion", page=pid)["items"] if i["id"] == cid)
    assert root["deleted"] and root["resolved"] and not root["quote"]
    post(alice, "edit-comment", 409, page=pid, id=cid, body="again @Al")
    post(alice, "delete-comment", 409, page=pid, id=cid)
    post(alice, "resolve", 409, page=pid, id=cid, done=False)
    post(al, "comment", 409, page=pid, parent=cid, body="reply")
    with site.db() as db:
        assert db.execute("SELECT COUNT(*) FROM anchors WHERE cid=?", (cid,)).fetchone()[0] == 0
    post(c, "delete-comment", page=pid, id=cid)
    with site.db() as db:
        assert db.execute("SELECT COUNT(*) FROM inbox WHERE cid=?", (cid,)).fetchone()[0] == 0

    # Page-less agent chat notification must appear in inbox
    uid_owner = sync["user"]["id"]
    with site.db(True) as db:
        db.execute("INSERT INTO chats VALUES('chat_iter9',?,'Agent Digest',0,?,?)", (uid_owner, site.seal([]), 1000))
        notify(db, "", None, [uid_owner], "agent", msg="每日简报已生成", chat="chat_iter9")
    items = post(c, "feed")["inbox"]
    assert any(i.get("chat") == "chat_iter9" for i in items)

    # Missing text on reminder / body on edit-comment return clean 422 instead of 500
    post(c, "reminder", 422, page=pid, due=2000000000000)


def test_sidebar_promoting_a_child_respects_its_requested_position_after_reload(server):
    """A moved child is already a root when the same transaction applies page_order."""
    app, c, _ = server
    state = post(c, "sync")
    pages = state["doc"]["pages"]
    home = pages[state["doc"]["home"]]
    folder = api.make_page("Folder", home["id"])
    child = api.make_page("Nested", folder["id"])
    other = api.make_page("Other")
    ids = [folder["id"], home["id"], other["id"]]
    home["blocks"].append(api.make_block("page", page=folder["id"]))
    folder["blocks"].append(api.make_block("page", page=child["id"]))
    commit(c, state, {p["id"]: p for p in (home, other, folder, child)})

    def roots(snapshot):
        return [k for k, p in snapshot["doc"]["pages"].items() if not p.get("parent")]

    saved = post(c, "sync")
    assert roots(saved) == ids[1:]
    home = saved["doc"]["pages"][home["id"]]
    folder = saved["doc"]["pages"][folder["id"]]
    home["blocks"].pop()
    folder["parent"] = None
    commit(c, saved, {p["id"]: p for p in (home, folder)}, page_order=ids + [child["id"]])
    reordered = post(c, "sync")
    assert roots(reordered) == ids
    assert reordered["doc"]["pages"][child["id"]]["parent"] == folder["id"]
    # A malformed or incomplete list must not rearrange unrelated roots.
    commit(c, reordered, page_order=ids[:1] * 3)
    assert roots(post(c, "sync")) == ids


def test_database_host_trash_refuses_hidden_usage_without_naming_the_other_page(server):
    app, owner, _ = server
    state = post(owner, "sync")
    doc = state["doc"]
    host = api.make_page("Host")
    pid = host["id"]
    doc["pages"][pid] = host
    did = api.write_note(doc, "create_database", {"title": "Tasks", "page_id": pid}, None)["database_id"]
    row = api.write_note(doc, "create_record", {"database_id": did, "title": "Item"}, None)["id"]
    commit(owner, state, {pid: host, row: doc["pages"][row]}, {did: doc["dbs"][did]})
    peer = add(app, owner, "host-observer")
    post(owner, "grant", page=pid, target=post(peer, "me")["user"]["id"], role=1)
    other = post(peer, "sync")
    private = api.make_page("Private observer")
    private["blocks"] = [api.make_block("link", page=row)]
    commit(peer, other, {private["id"]: private})
    state = post(owner, "sync")
    assert private["id"] not in state["doc"]["pages"]
    reply = commit(owner, state, {pid: dict(host, trash=123)}, status=409)
    assert private["id"] not in str(reply) and private["title"] not in str(reply)
    state = post(owner, "sync")
    assert not state["doc"]["pages"][pid].get("trash")
    other = post(peer, "sync")
    assert other["doc"]["pages"][private["id"]]["blocks"] == private["blocks"]
    commit(peer, other, {private["id"]: dict(private, blocks=[api.make_block()])})
    commit(owner, post(owner, "sync"), {pid: dict(host, trash=234)})
    assert post(owner, "sync")["doc"]["pages"][pid]["trash"] == 234


def test_database_purge_preserves_references_restored_after_soft_delete(server):
    _, owner, _ = server
    state = post(owner, "sync")
    doc = state["doc"]
    host = api.make_page("Host")
    pid = host["id"]
    doc["pages"][pid] = host
    did = api.write_note(doc, "create_database", {"title": "Tasks", "page_id": pid}, None)["database_id"]
    row = api.write_note(doc, "create_record", {"database_id": did, "title": "Task"}, None)["id"]
    other = api.make_page("Reference")
    other["blocks"] = [api.make_block("link", page=row)]
    oid = other["id"]
    commit(owner, state, {pid: host, oid: other, row: doc["pages"][row]}, {did: doc["dbs"][did]})
    commit(owner, post(owner, "sync"), {oid: dict(other, trash=111)})
    state = post(owner, "sync")
    saved = {"block": host["blocks"][-1], "index": 0, "rows": [row]}
    commit(owner, state, {pid: dict(host, blocks=[api.make_block()]), row: dict(doc["pages"][row], trash=222)},
           {did: dict(doc["dbs"][did], trash=222, removed=saved)})
    assert post(owner, "sync")["doc"]["dbs"][did]["trash"] == 222
    commit(owner, post(owner, "sync"), {oid: other})
    commit(owner, post(owner, "sync"), {row: None}, {did: None}, status=409)
    restored = post(owner, "sync")["doc"]
    assert restored["dbs"][did]["removed"]["rows"] == [row] and row in restored["pages"]
    commit(owner, post(owner, "sync"), {oid: dict(other, blocks=[api.make_block()])})
    commit(owner, post(owner, "sync"), {row: None}, {did: None})
    assert did not in post(owner, "sync")["doc"]["dbs"]


def test_host_purge_requires_all_owned_tables_even_when_empty(server):
    _, owner, _ = server
    state = post(owner, "sync")
    doc = state["doc"]
    host = api.make_page("Host")
    pid = host["id"]
    doc["pages"][pid] = host
    did = api.write_note(doc, "create_database", {"title": "Tasks", "page_id": pid}, None)["database_id"]
    commit(owner, state, {pid: host}, {did: doc["dbs"][did]})
    commit(owner, post(owner, "sync"), {pid: dict(host, trash=111)})
    state = post(owner, "sync")
    commit(owner, state, {pid: None}, status=422)
    assert pid in post(owner, "sync")["doc"]["pages"]
    commit(owner, state, {pid: None}, {did: None})
    assert did not in post(owner, "sync")["doc"]["dbs"]


def test_replayed_receipt_returns_current_projection_without_rolling_back_a_peer(server):
    app, owner, _ = server
    pid = post(owner, "sync")["doc"]["home"]
    peer = add(app, owner, "parallel-editor", "guest", pid, 4)
    state = post(owner, "sync")
    edited = dict(state["doc"]["pages"][pid], title="First edit")
    request = dict(
        request=api.new_id(),
        versions=state["versions"],
        since=state["rev"],
        access=state["access"],
        delta={"pages": {pid: edited}},
    )
    first = post(owner, "commit", **request)
    second = post(peer, "sync")
    follow = dict(second["doc"]["pages"][pid], title="Second edit")
    commit(peer, second, {pid: follow})
    live = post(owner, "sync")
    replay = post(owner, "commit", **request)
    assert replay["duplicate"] and replay["commit"] == first["commit"] < live["rev"]
    assert replay["rev"] == live["rev"]
    assert replay["doc"]["pages"][pid]["title"] == "Second edit"
    assert post(peer, "sync")["doc"]["pages"][pid]["title"] == "Second edit"


@pytest.mark.parametrize("visibility", ["visible", "private", "none"])
def test_nested_database_view_keeps_its_host_record_and_outer_database(server, visibility):
    """One deletion proposes both tables. A live inner view needs its entire host chain."""
    app, owner, _ = server
    state = post(owner, "sync")
    doc = state["doc"]
    host = api.make_page("Alpha")
    pid = host["id"]
    doc["pages"][pid] = host

    def create_table(page_id, title):
        spec = {"title": title, "page_id": page_id}
        did = api.write_note(doc, "create_database", spec, None)["database_id"]
        args = {"database_id": did, "title": title + " row"}
        rid = api.write_note(doc, "create_record", args, None)["id"]
        return did, rid

    outer, row = create_table(pid, "Projects")
    inner, task = create_table(row, "Tasks")
    outer_source = host["blocks"][-1]
    inner_source = doc["pages"][row]["blocks"][-1]

    def linked():
        view = dict(inner_source["views"][0], id=api.new_id())
        return api.make_block("database", db=inner, linked=True, views=[view])

    tail = api.make_block("text", "Keep this sibling")
    host["blocks"] = [
        api.make_block("toggle", "Group", closed=True),
        dict(outer_source, depth=1),
        dict(linked(), depth=1),
        tail,
    ]
    commit(owner, state, {k: doc["pages"][k] for k in (pid, row, task)}, doc["dbs"])
    # Remove the inner source first. Alpha still links to it.
    state = post(owner, "sync")
    record = dict(state["doc"]["pages"][row], blocks=[api.make_block("text", "Project body")])
    commit(owner, state, {row: record})
    reader = owner
    if visibility == "private":
        reader = add(app, owner, "nested-reader")
        post(owner, "grant", page=pid, target=post(reader, "me")["user"]["id"], role=1)
    if visibility != "none":
        gamma = api.make_page("Gamma")
        gamma["blocks"] = [linked()]
        commit(reader, post(reader, "sync"), {gamma["id"]: gamma})
        read = post(reader, "sync")["doc"]
        assert task in read["pages"] and read["pages"][gamma["id"]]["blocks"] == gamma["blocks"]

    state = post(owner, "sync")
    if visibility == "private":
        assert gamma["id"] not in state["doc"]["pages"]
    pages = {pid: dict(state["doc"]["pages"][pid], blocks=[tail])}
    tables = {}
    for did, rid, src in [(outer, row, outer_source), (inner, task, inner_source)]:
        pages[rid] = dict(state["doc"]["pages"][rid], trash=123)
        removed = {"block": src, "index": 0, "rows": [rid]}
        tables[did] = dict(state["doc"]["dbs"][did], trash=123, removed=removed)
    reply = commit(owner, state, pages, tables)
    if visibility == "private":
        assert gamma["id"] not in str(reply) and gamma["title"] not in str(reply)
    saved = post(owner, "sync")["doc"]
    assert saved["pages"][pid]["blocks"] == [tail]
    assert saved["pages"][row]["blocks"] == record["blocks"]
    assert saved["dbs"][inner]["page"] == row and saved["pages"][row]["db"] == outer
    for did, rid in ((outer, row), (inner, task)):
        assert bool(saved["dbs"][did].get("trash")) == (visibility == "none")
        assert bool(saved["pages"][rid].get("trash")) == (visibility == "none")
    if visibility != "none":
        read = post(reader, "sync")["doc"]
        assert read["pages"][gamma["id"]]["blocks"] == gamma["blocks"]
        assert read["pages"][task]["db"] == inner and read["dbs"][inner]["page"] == row


@pytest.mark.parametrize("reference", ["link", "mention"])
def test_database_purge_rechecks_private_links_to_a_record_child_page(server, reference):
    """A hidden reference to a child page still reaches the containing record's database."""
    app, owner, _ = server
    state = post(owner, "sync")
    doc = state["doc"]
    host = api.make_page("Projects")
    pid = host["id"]
    doc["pages"][pid] = host
    did = api.write_note(doc, "create_database", {"title": "Tasks", "page_id": pid}, None)["database_id"]
    row = api.write_note(doc, "create_record", {"database_id": did, "title": "Task"}, None)["id"]
    child = api.make_page("Task notes", row)
    cid = child["id"]
    doc["pages"][row]["blocks"] = [api.make_block("page", page=cid)]
    commit(owner, state, {pid: host, row: doc["pages"][row], cid: child}, doc["dbs"])

    peer = add(app, owner, "private-note-reader")
    post(owner, "grant", page=pid, target=post(peer, "me")["user"]["id"], role=1)
    private = api.make_page("Gamma note")
    gid = private["id"]
    private["blocks"] = [
        api.make_block("link", page=cid)
        if reference == "link"
        else api.make_block("text", f'<a href="#/{cid}" data-ref="{cid}">note</a>')
    ]
    commit(peer, post(peer, "sync"), {gid: private})
    assert cid in post(peer, "sync")["doc"]["pages"]
    commit(peer, post(peer, "sync"), {gid: dict(private, trash=111)})
    state = post(owner, "sync")
    assert gid not in state["doc"]["pages"]
    removed = {"block": host["blocks"][-1], "index": 0, "rows": [row]}
    pages = {pid: dict(host, blocks=[api.make_block()]), row: dict(doc["pages"][row], trash=222)}
    commit(owner, state, pages, {did: dict(doc["dbs"][did], trash=222, removed=removed)})
    assert post(owner, "sync")["doc"]["dbs"][did]["trash"] == 222

    # Restore Gamma using only its projected data. The service retains inaccessible links.
    state = post(peer, "sync")
    restored = state["doc"]["pages"][gid]
    restored.pop("trash")
    commit(peer, state, {gid: restored})
    assert cid not in post(peer, "sync")["doc"]["pages"]
    reply = commit(owner, post(owner, "sync"), {row: None, cid: None}, {did: None}, status=409)
    assert gid not in str(reply) and private["title"] not in str(reply)
    saved = post(owner, "sync")["doc"]
    assert saved["dbs"][did]["trash"] == 222
    assert saved["pages"][cid]["parent"] == row and saved["pages"][row]["db"] == did
    # A referring page in Trash is no longer a live root.
    state = post(peer, "sync")
    commit(peer, state, {gid: dict(state["doc"]["pages"][gid], trash=333)})
    commit(owner, post(owner, "sync"), {row: None, cid: None}, {did: None})
    saved = post(owner, "sync")["doc"]
    assert did not in saved["dbs"] and cid not in saved["pages"] and row not in saved["pages"]



@pytest.mark.parametrize("route", ["editor", "mcp-visible", "mcp-private"])
def test_removing_shared_child_block_keeps_database_access_via_inherited_role(server, route):
    app, owner, _ = server
    state = post(owner, "sync")
    doc = state["doc"]
    folder = api.make_page("Folder")
    fid = folder["id"]
    host = api.make_page("Alpha", fid)
    pid = host["id"]
    section = api.make_block("toggle", "Section", closed=True)
    remaining = [api.make_block("text", "Keep this sibling")]
    folder["blocks"] = [section, api.make_block("page", page=pid, depth=1), *remaining]
    doc["pages"][pid] = host
    did = api.write_note(doc, "create_database", {"title": "Tasks", "page_id": pid}, None)["database_id"]
    rid = api.write_note(doc, "create_record", {"database_id": did, "title": "Task"}, None)["id"]
    commit(owner, state, {fid: folder, pid: host, rid: doc["pages"][rid]}, doc["dbs"])

    peer = add(app, owner, "folder-observer")
    post(owner, "grant", page=fid, target=post(peer, "me")["user"]["id"], role=1)
    gamma = api.make_page("Private Gamma")
    gid = gamma["id"]
    gamma["blocks"] = [
        api.make_block("database", db=did, linked=True, views=[dict(host["blocks"][0]["views"][0], id=api.new_id())])
    ]
    commit(peer, post(peer, "sync"), {gid: gamma})
    before = post(peer, "sync")
    assert before["dbRoles"][did] == 1 and rid in before["doc"]["pages"]
    assert before["doc"]["pages"][gid]["blocks"] == gamma["blocks"]

    state = post(owner, "sync")
    assert gid not in state["doc"]["pages"]
    if route == "editor":
        reply = commit(owner, state, {fid: dict(folder, blocks=remaining), pid: dict(host, trash=111, removedAt=0)})
    else:
        RIGHTS = ("read", "search", "create", "update", "delete", "upload")
        from test_remote_mcp import Remote

        if route == "mcp-visible":
            other = api.make_page("Other")
            other["blocks"] = [api.make_block("link", page=pid)]
            commit(owner, state, {other["id"]: other})
        remote = Remote(app, owner, {"rights": list(RIGHTS), "all": True})
        result = remote.tool("remove_block", page_id=fid, block_id=section["id"], if_revision=post(owner, "sync")["rev"])
        assert "activityId" in result and not result.get("pending")
        reply = result
    assert gid not in str(reply)
    saved = post(owner, "sync")["doc"]
    assert saved["pages"][fid]["blocks"] == remaining
    assert not saved["pages"][pid].get("trash") and not saved["dbs"][did].get("trash")
    after = post(peer, "sync")
    assert after["dbRoles"].get(did) == 1 and rid in after["doc"]["pages"]
    assert after["doc"]["pages"][gid]["blocks"] == gamma["blocks"]


def test_page_matches_folds_the_query_and_preserves_utf16_offsets(server):
    _, client, _ = server
    state = post(client, "sync")
    pid = state["doc"]["home"]
    page = state["doc"]["pages"][pid]
    page["blocks"][0]["html"] = "🌿 这里 AlphaProtocol BugFixToken"
    commit(client, state, {pid: page})
    state = post(client, "sync")
    for term in ("AlphaProtocol", "ALPHAPROTOCOL", "alphaprotocol"):
        matches = post(client, "page-matches", query=term, user=state["user"]["id"], workspace="",
                       access=state["access"], pages={pid: state["versions"]["pages"][pid]})["matches"]
        assert matches[pid]["at"] == 6
        assert matches[pid]["block"] == page["blocks"][0]["id"]


def test_page_watch_respects_owner_choice_and_muted_replies_and_edits(server):
    app, owner, _ = server
    pid = post(owner, "sync")["doc"]["home"]
    post(owner, "profile", name="Alice")
    writer = add(app, owner, "writer", "guest", pid, 2)
    assert post(owner, "discussion", page=pid)["watch"] == "comments"
    assert post(writer, "discussion", page=pid)["watch"] == "mentions"
    post(writer, "comment", page=pid, body="default")
    post(owner, "watch", page=pid, mode="mentions")
    post(writer, "comment", page=pid, body="normal")
    post(writer, "comment", page=pid, body="@Alice hello")
    root = post(owner, "comment", page=pid, body="question")["id"]
    post(writer, "comment", page=pid, parent=root, body="answer")
    assert sorted(i["kind"] for i in post(owner, "feed")["inbox"]) == ["comment", "mention", "reply"]
    post(writer, "watch", page=pid, mode="off")
    before = post(writer, "feed")["inbox"]
    post(owner, "comment", page=pid, parent=root, body="second answer")
    post(owner, "comment", page=pid, body="@writer muted")
    post(owner, "edit-comment", page=pid, id=root, body="@writer edited")
    assert post(writer, "feed")["inbox"] == before


def test_suggestion_closure_lock_and_trash_states(server):
    app, owner, _ = server
    state = post(owner, "sync")
    pid = state["doc"]["home"]
    block = state["doc"]["pages"][pid]["blocks"][0]
    writer = add(app, owner, "writer", "guest", pid, 2)
    editor = add(app, owner, "editor", "guest", pid, 4)

    def suggestion(word):
        return post(writer, "comment", page=pid, block=block["id"], quote="第一条",
                    replacement=word, body="suggest")["id"]

    closed = suggestion("alternate")
    post(writer, "resolve", page=pid, id=closed, done=True)
    for accept in [True, False]:
        post(owner, "review", 409, page=pid, id=closed, accept=accept)
    post(writer, "resolve", page=pid, id=closed, done=False)
    post(owner, "review", page=pid, id=closed, accept=False)
    post(writer, "resolve", 409, page=pid, id=closed, done=False)

    pending = suggestion("updated")
    current = post(owner, "sync")
    page = current["doc"]["pages"][pid]
    commit(owner, current, {pid: dict(page, locked=True)})
    for client in (owner, editor):
        post(client, "resolve", 403, page=pid, id=pending, done=True)
        for accept in (False, True):
            post(client, "review", 403, page=pid, id=pending, accept=accept)
    post(writer, "resolve", page=pid, id=pending, done=True)
    post(writer, "resolve", page=pid, id=pending, done=False)
    current = post(owner, "sync")
    commit(owner, current, {pid: dict(page, locked=False, trash=123)})
    for action, payload in [
        ("comment", {"body": "deleted"}), ("review", {"id": pending, "accept": True}),
        ("resolve", {"id": pending}), ("watch", {"mode": "all"}),
        ("reminder", {"text": "later", "due": 2000000000000}), ("reaction", {"id": pending, "emoji": "👍"}),
    ]:
        post(owner, action, 403, page=pid, **payload)
    current = post(owner, "sync")
    assert current["doc"]["pages"][pid]["blocks"][0]["html"] == block["html"]
    commit(owner, current, {pid: page})
    post(owner, "review", page=pid, id=pending, accept=True)
    post(writer, "resolve", 409, page=pid, id=pending, done=False)
