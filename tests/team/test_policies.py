"""Functional isolation checks using disposable sample data."""

import hashlib
import time

import pytest

from conftest import add, commit, post, public

from notebook_api import make_block, make_page, text_of
from server import PART
from team.core import uid


def group_db(c, member):
    snap = post(c, "sync")
    pid = snap["doc"]["home"]
    p = snap["doc"]["pages"][pid]
    did = uid()
    names = [
        ("title", "title"),
        ("person", "assignee"),
        ("text", "confidential"),
        ("text", "body"),
        ("file", "media"),
    ]
    cols = [dict(type=t, id=i, width=200, name=i, options=[]) for t, i in names]
    db = dict(id=did, title="清单", page=pid, seq=2, order=[], templates=[], columns=cols)
    view = dict(
        id=uid(), name="全部", layout="table", widths={}, wrap={}, calc={}, sorts=[], hidden=[], filters=[]
    )
    p["blocks"].append(make_block("database", db=did, views=[view]))
    pages = {pid: p}
    for position, who in enumerate([member, snap["user"]["id"]]):
        record = make_page("可见" if not position else "不公开", pid, db=did, num=position + 1)
        record["props"] = dict(assignee=[who], confidential="保密", body="初始值")
        pages[record["id"]] = record
        db["order"].append(record["id"])
    commit(c, snap, pages, {did: db})
    return pid, did, *db["order"]


def test_assigned_records_and_fields(server):
    app, c, _ = server
    member = add(app, c, "ben")
    user = post(member, "sync")["user"]["id"]
    pid, did, yes, no = group_db(c, user)
    post(c, "grant", page=pid, target=user, role=1)
    post(
        c,
        "rules",
        page=pid,
        db=did,
        rules=dict(
            person="assignee", onlyAssigned=True, assigned=3, columns=dict(confidential={"default": 0})
        ),
    )
    b = post(member, "sync")
    assert b["roles"][pid] == 1 and b["roles"][yes] == 3 and no not in str(b)
    assert "保密" not in str(b) and "confidential" not in str(b)
    assert "assignee" in b["readOnly"][did]
    rp = b["doc"]["pages"][yes]
    rp["props"]["body"] = "更新"
    commit(member, b, {yes: rp})
    b = post(member, "sync")
    rp = b["doc"]["pages"][yes]
    rp["props"]["confidential"] = "禁止"
    commit(member, b, {yes: rp}, status=403)
    rp["props"].pop("confidential")
    rp["props"]["assignee"] = []
    commit(member, b, {yes: rp}, status=403)
    a = post(c, "sync")
    actual = a["doc"]["pages"][yes]
    assert actual["props"]["confidential"] == "保密" and actual["props"]["body"] == "更新"
    actual["props"]["assignee"] = []
    commit(c, a, {yes: actual})
    assert yes not in post(member, "sync")["doc"]["pages"]


def test_space_roles_and_inheritance(server):
    app, c, _ = server
    m = add(app, c, "drew")
    user = post(m, "sync")["user"]["id"]
    a = post(c, "sync")
    pid = a["doc"]["home"]
    child = make_page("内部", pid)
    commit(c, a, {child["id"]: child})
    space = post(c, "space", name="创作", visibility="private")["id"]
    post(c, "move-space", page=pid, space=space)
    assert not post(m, "members")["spaces"]
    post(c, "membership", id=space, user=user, role=2)
    snap = post(m, "sync")
    assert snap["roles"][child["id"]] == 2 and snap["areas"][pid] == space
    post(c, "inherit", page=child["id"], on=False)
    assert child["id"] not in post(m, "sync")["doc"]["pages"]
    g, path, res = public(app, c, pid, children=True)
    assert child["id"] not in res["doc"]["pages"]
    post(c, "membership", id=space, user=user, role=0)
    assert pid not in post(m, "sync")["doc"]["pages"]
    post(m, "join-space", 403, id=space)
    post(c, "space", name="创作", id=space, visibility="open", role=1)
    post(m, "join-space", id=space)
    assert post(m, "sync")["roles"][pid] == 1
    post(m, "leave", id=space)
    assert pid not in post(m, "sync")["doc"]["pages"]


def test_history_confirmation_reads_the_current_page_version(server):
    app, owner, _ = server
    initial = post(owner, "sync")
    pid = initial["doc"]["home"]
    page = initial["doc"]["pages"][pid]
    page["title"] = "Draft"
    other = make_page("Other")
    commit(owner, initial, {pid: page, other["id"]: other})
    editor = add(app, owner, "peer", "guest", pid, 4)
    snapshot = post(owner, "sync")
    revision = snapshot["versions"]["pages"][pid]

    def latest():
        entries = post(owner, "history", page=pid, latest=True)["history"]
        assert len(entries) == 1
        return entries[0]["rev"]

    assert latest() == revision
    assert post(owner, "history", page=pid, rev=revision)["history"]["title"] == "Draft"
    assert post(owner, "sync")["rev"] == snapshot["rev"]
    other["title"] = "Unrelated edit"
    commit(owner, snapshot, {other["id"]: other})
    assert latest() == revision

    peer = post(editor, "sync")
    updated = peer["doc"]["pages"][pid]
    updated["title"] = "After preview"
    commit(editor, peer, {pid: updated})
    assert latest() > revision
    assert latest() == post(owner, "sync")["versions"]["pages"][pid]
    assert post(owner, "history", page=pid, rev=revision)["history"]["title"] == "Draft"
    post(editor, "history", 403, page=pid, latest=True)


def test_editor_and_public_menu_actions(server):
    app, owner, _ = server
    original = post(owner, "sync")
    pid = original["doc"]["home"]
    page = original["doc"]["pages"][pid]
    page["blocks"].append(make_block("text", "shared text"))
    commit(owner, original, {pid: page})
    editor = add(app, owner, "editonly", "guest", pid, 4)
    reader = add(app, owner, "readonly", "guest", pid, 1)
    commenter = add(app, owner, "respond", "guest", pid, 2)
    visitor, path, _ = public(app, owner, pid)

    # A person who can read a discussion may still be unable to post a reply.
    post(reader, "comment", 403, page=pid, body="draft")
    post(commenter, "comment", page=pid, body="reply")
    assert len(post(reader, "discussion", page=pid)["items"]) == 1
    for account in (reader, commenter):
        state = post(account, "sync")
        changed = state["doc"]["pages"][pid]
        changed["blocks"][-1]["html"] = "new"
        commit(account, state, {pid: changed}, status=403)

    assert "history" in post(owner, "history", page=pid)
    for actor, prefix in ((editor, ""), (visitor, path)):
        state = post(actor, "sync", path=prefix)
        current = state["doc"]["pages"][pid]
        assert state["roles"][pid] == 4
        post(actor, "history", 403, path=prefix, page=pid)
        for change in ({"locked": True}, {"trash": 123}):
            commit(actor, state, {pid: dict(current, **change)}, path=prefix, status=403)
        if prefix:
            for change in ({"icon": "☀"}, {"cover": {"type": "color", "value": "blue"}}):
                commit(actor, state, {pid: dict(current, **change)}, path=prefix, status=403)
            did = uid()
            column = dict(type="title", id="title", name="Title", width=200, options=[])
            database = dict(
                id=did, title="Sample", page=pid, seq=0, order=[], templates=[], columns=[column]
            )
            view = dict(
                id=uid(), name="Table", layout="table", widths={}, wrap={}, calc={}, sorts=[], hidden=[], filters=[]
            )
            block = make_block("database", db=did, views=[view])
            nested = dict(current, blocks=current["blocks"] + [block])
            commit(actor, state, {pid: nested}, {did: database}, path=prefix, status=403)
        assert post(actor, "sync", path=prefix)["doc"]["pages"][pid] == current
        # Rejected actions leave the page unchanged and ordinary editing still works.
        label = "guest body" if prefix else "account body"
        current["blocks"][-1]["html"] = label
        commit(actor, state, {pid: current}, path=prefix)
        stored = post(owner, "sync")["doc"]
        assert stored["pages"][pid]["blocks"][-1]["html"] == label
        assert stored["dbs"] == original["doc"]["dbs"]


def test_public_records_and_concurrent_inserts(server):
    app, c, _ = server
    pid, did, yes, no = group_db(c, post(c, "sync")["user"]["id"])
    g, path, b = public(app, c, pid)
    assert not b["doc"]["dbs"] and len(b["doc"]["pages"]) == 1
    post(c, "link", page=pid, role=4, records=True)
    b = post(g, "sync", path=path)
    assert "assignee" not in b["doc"]["pages"][yes]["props"]

    def insert(client, state, title, prefix):
        db = state["doc"]["dbs"][did]
        row = make_page(title, pid, db=did, num=3)
        db["order"].append(row["id"])
        db["seq"] += 1
        part = commit(
            client,
            state,
            {row["id"]: row},
            {did: db},
            path=prefix,
            page_order=list(state["doc"]["pages"]) + [row["id"]],
        )
        assert not part["full"] and part["roles"][row["id"]] >= 4
        return row["id"]

    first = insert(c, post(c, "sync"), "a", "")
    second = insert(g, b, "b", path)
    after = post(c, "sync")["doc"]
    assert after["pages"][first]["num"] == 3 and after["pages"][second]["num"] == 4
    assert set(after["dbs"][did]["order"]) == {yes, no, first, second}
    assert after["dbs"][did]["seq"] == 4
    b = post(g, "sync", path=path)
    d = b["doc"]["dbs"][did]
    d["columns"][0]["name"] = "改结构"
    commit(g, b, dbs={did: d}, status=403, path=path)


def test_stable_receipt_and_separate_preferences(server):
    app, c, _ = server
    a = post(c, "sync")
    pid = a["doc"]["home"]
    g = add(app, c, "vera", "guest", pid, 4)
    post(c, "watch", page=pid, mode="all")
    b = post(g, "sync")
    p = b["doc"]["pages"][pid]
    p["title"] = "第一次"
    payload = dict(
        request="first-edit", versions=b["versions"], delta={"pages": {pid: p}, "favorites": [pid]}
    )
    x = post(g, "commit", **payload)
    y = post(g, "commit", **payload)
    assert x["commit"] == y["commit"] and y["duplicate"] and y["user"] == b["user"]
    assert len(post(c, "feed")["inbox"]) == 1
    p["title"] = "再次"
    post(g, "commit", 409, **payload)
    assert post(c, "sync")["doc"]["favorites"] == []
    assert post(g, "sync")["doc"]["favorites"] == [pid]


def test_chunk_authorization_and_revocation(server):
    app, c, _ = server
    a = post(c, "sync")
    pid = a["doc"]["home"]
    g = add(app, c, "min", "guest", pid, 4)
    data = [b"z" * PART, b"end"]
    key = hashlib.sha256(b"".join(hashlib.sha256(piece).digest() for piece in data)).hexdigest()
    path = "/api/uploads/" + key

    def upload(part):
        start = part * PART
        total = PART + 3
        res = g.put(
            path,
            headers={
                "Content-Range": f"bytes {start}-{start + len(data[part]) - 1}/{total}",
                "Content-Type": "video/mp4",
            },
            content=data[part],
        )
        assert res.status_code == 200, res.text
        return res.json()

    assert upload(0) == {"offset": PART}
    assert g.get(path).json()["offset"] == PART
    assert c.get(path).json()["offset"] == 0
    result = upload(1)
    b = post(g, "sync")
    p = b["doc"]["pages"][pid]
    p["blocks"].append(make_block("video", media=dict(asset=result["id"], mime="video/mp4")))
    commit(g, b, {pid: p})
    url = "/api/assets/" + result["id"]
    assert c.get(url, headers={"Range": "bytes=-3"}).content == b"end"
    assert g.get(url, headers={"Range": "bytes=3-8"}).status_code == 206
    assert g.head(url).headers["content-length"] == str(PART + 3)
    post(c, "grant", page=pid, target=b["user"]["id"], role=0)
    assert g.get(url).status_code == 404
    assert c.head(url).status_code == 200


def test_invalid_table_is_not_saved(server):
    app, c, _ = server
    a = post(c, "sync")
    pid = a["doc"]["home"]
    p = a["doc"]["pages"][pid]
    p["blocks"].append(
        make_block(
            "table", cells=[["a", "b"]], widths=[60, 60], merges=[dict(top=0, left=0, right=2, bottom=0)]
        )
    )
    commit(c, a, {pid: p}, status=422)
    assert post(c, "sync")["rev"] == a["rev"]
    pid, did, *_ = group_db(c, a["user"]["id"])
    a = post(c, "sync")
    p = a["doc"]["pages"][pid]
    p["blocks"][-1]["views"][0]["filters"] = ["invalid"]
    commit(c, a, {pid: p}, status=422)
    d = a["doc"]["dbs"][did]
    d["columns"][1]["options"] = [None]
    commit(c, a, dbs={did: d}, status=422)


def test_mentions_do_not_grant_access(server):
    app, c, _ = server
    a = post(c, "sync")
    pid = a["doc"]["home"]
    member = add(app, c, "lin")
    other = add(app, c, "fran")
    recipient = post(member, "sync")["user"]["id"]
    private = post(other, "sync")["user"]["id"]
    post(c, "grant", page=pid, target=recipient, role=1)
    page = a["doc"]["pages"][pid]
    page["blocks"][0]["html"] = (
        f'<span data-person="{recipient}">@lin</span> <span data-person="{private}">@fran</span>'
    )
    commit(c, a, {pid: page})
    a = post(c, "sync")
    page["blocks"][0]["html"] += " 你好"
    commit(c, a, {pid: page})
    feed = post(member, "feed")["inbox"]
    assert [x["kind"] for x in feed].count("mention") == 1
    assert not post(other, "feed")["inbox"]
    assert pid not in post(other, "sync")["doc"]["pages"]


def test_overlapping_replacement_conflict(server):
    app, c, _ = server
    a = post(c, "sync")
    pid = a["doc"]["home"]
    g, path, b = public(app, c, pid)
    owner = a["doc"]["pages"][pid]
    guest = b["doc"]["pages"][pid]
    owner["blocks"][0]["html"] = "tomorrow"
    guest["blocks"][0]["html"] = "yesterday"
    commit(c, a, {pid: owner})
    commit(g, b, {pid: guest}, path=path, status=409)
    assert post(c, "sync")["doc"]["pages"][pid]["blocks"][0]["html"] == "tomorrow"


def test_existing_account_invitation(server):
    app, c, _ = server
    pid = post(c, "sync")["doc"]["home"]
    m = add(app, c, "lee")
    code = post(c, "invite", kind="guest", page=pid, role=2)["code"]
    post(c, "accept", 409, invite=code)
    post(m, "accept", invite=code)
    b = post(m, "sync")
    assert b["user"]["kind"] == "member" and b["roles"][pid] == 2
    post(m, "accept", 410, invite=code)
    other = post(c, "invite", kind="guest", page=pid, role=1)["code"]
    post(m, "accept", invite=other)
    assert post(m, "sync")["roles"][pid] == 2


def test_public_discussions_are_link_scoped(server):
    app, c, _ = server
    pid = post(c, "sync")["doc"]["home"]
    private = post(c, "comment", page=pid, body="仅在内部讨论")["id"]
    visitor, path, session = public(app, c, pid)
    assert post(visitor, "discussion", path=path, page=pid)["items"] == []
    post(visitor, "comment", 403, path, page=pid, parent=private, body="不应加入内部讨论")
    visible = post(visitor, "comment", path=path, page=pid, body="公开讨论")["id"]
    post(c, "comment", page=pid, parent=visible, body="公开答复")
    items = post(visitor, "discussion", path=path, page=pid)["items"]
    assert [item["body"] for item in items] == ["公开讨论", "公开答复"]
    post(c, "link", page=pid, role=4, rotate=True)
    second, path2, _ = public(app, c, pid)
    assert post(second, "discussion", path=path2, page=pid)["items"] == []
    assert len(post(c, "discussion", page=pid)["items"]) == 3


def test_review_across_marks_and_atomic_batch(server):
    app, c, _ = server
    a = post(c, "sync")
    pid = a["doc"]["home"]
    p = a["doc"]["pages"][pid]
    b = p["blocks"][0]
    b["html"] = "A<b>项目</b>说明，不变的<b>结尾</b>。"
    commit(c, a, {pid: p})
    g = add(app, c, "reader", "guest", pid, 2)

    def propose(q, r):
        return post(g, "comment", page=pid, block=b["id"], quote=q, replacement=r, body="建议")["id"]

    first = propose("项目说明", "计划")
    second = propose("不变的", "确认后")
    third = propose("说明", "介绍")
    post(c, "review", 409, page=pid, accept=True, ids=[first, third])
    rows = post(c, "discussion", page=pid)["items"]
    assert all("before" not in m["proposal"] and m["proposal"]["status"] == "pending" for m in rows)
    post(c, "review", page=pid, accept=True, ids=[first, second])
    assert post(c, "sync")["doc"]["pages"][pid]["blocks"][0]["html"] == "A计划，确认后<b>结尾</b>。"
    post(c, "review", 409, page=pid, accept=True, id=third)


def test_move_and_role_preview_and_space_requests(server):
    app, c, _ = server
    m = add(app, c, "ping")
    user = post(m, "sync")["user"]["id"]
    pid, did, yes, no = group_db(c, user)
    space = post(c, "space", name="编辑部", visibility="closed")["id"]
    post(m, "request-space", id=space)
    assert post(c, "members")["spaces"][0]["requests"] == [user]
    post(c, "membership", id=space, role=4, user=user)
    change = post(c, "move-preview", page=pid, space=space)
    assert change["changes"] == [dict(name="ping", old=0, role=4)]
    post(c, "move-space", page=pid, space=space, access=change["access"])
    post(
        c,
        "rules",
        page=pid,
        db=did,
        rules=dict(
            person="assignee", onlyAssigned=True, assigned=3, columns={"confidential": {"default": 0}}
        ),
    )
    r = post(c, "preview", page=pid, target=user)
    assert r["role"] == 4 and r["tables"][0]["rows"] == 1
    assert r["tables"][0]["samples"] == ["可见"] and "confidential" not in str(r)
    post(m, "preview", 403, page=pid, target=user)
    post(c, "rules", page=pid, db=did, rules=dict(person="@creator", onlyAssigned=True, assigned=3))
    b = post(m, "sync")
    assert not b["doc"]["dbs"][did]["order"]
    record = make_page("个人记录", pid, db=did, num=3)
    d = b["doc"]["dbs"][did]
    d["order"].append(record["id"])
    d["seq"] += 1
    commit(m, b, {record["id"]: record}, {did: d})
    assert post(m, "sync")["doc"]["dbs"][did]["order"] == [record["id"]]
    post(c, "transfer-space", id=space, user=user)
    post(c, "remove-space", 403, id=space)
    post(m, "remove-space", id=space)
    assert pid not in post(m, "sync")["doc"]["pages"] and pid in post(c, "sync")["doc"]["pages"]


def test_protected_inline_refs_are_not_sent_or_destroyed(server):
    app, c, _ = server
    a = post(c, "sync")
    pid = a["doc"]["home"]
    person = a["user"]["id"]
    private = make_page("保密的页面")
    original = f'<a href="#/{private["id"]}?block=demo"><strong>保密的页面</strong></a>'
    p = a["doc"]["pages"][pid]
    p["blocks"][0]["html"] = f'开头 {original} <span data-person="{person}">@某同事</span>'
    p["blocks"].append(make_block("table", widths=[100, 180], cells=[[original, "备注"]]))
    commit(c, a, {pid: p, private["id"]: private})
    g, path, b = public(app, c, pid)
    assert (
        private["id"] not in str(b)
        and "保密的页面" not in str(b)
        and person not in str(b)
        and "@某同事" not in str(b)
    )
    shown = b["doc"]["pages"][pid]
    assert shown["blocks"][0]["html"].count("data-bl-private") == 2
    shown["blocks"][0]["html"] += " 外部留言"
    shown["blocks"][-1]["cells"][0][1] = "访客备注"
    commit(g, b, {pid: shown}, path=path)
    latest = post(c, "sync")["doc"]["pages"][pid]
    assert original in latest["blocks"][0]["html"] and latest["blocks"][0]["html"].endswith(" 外部留言")
    assert "@某同事" in latest["blocks"][0]["html"]
    assert latest["blocks"][-1]["cells"] == [[original, "访客备注"]]
    b = post(g, "sync", path=path)
    shown = b["doc"]["pages"][pid]
    shown["blocks"][0]["html"] = "移除隐藏链接"
    commit(g, b, {pid: shown}, path=path, status=409)
    assert post(c, "sync")["doc"]["pages"][pid] == latest


def test_anonymous_upload_budget_charges_incomplete_parts(server):
    from team.core import now

    app, c, site = server
    pid = post(c, "sync")["doc"]["home"]
    visitor, url, state = public(app, c, pid, uploads=True)
    with site.db(True) as db:
        link = db.execute("SELECT id FROM links WHERE pid=?", (pid,)).fetchone()[0]
        db.execute("INSERT INTO public_usage VALUES(?,?,?)", (link, (512 << 20) - PART - 1, now()))
    part = url + "/api/uploads/" + "0" * 64
    response = visitor.put(
        part, headers={"Content-Range": f"bytes 0-{PART - 1}/{PART + 32}"}, content=b"a" * PART
    )
    assert response.status_code == 200 and response.json()["offset"] == PART
    assert visitor.post(url + "/api/assets", content=b"xx").status_code == 429
    assert visitor.post(url + "/api/assets", content=b"x").status_code == 200
    with site.db(True) as db:
        db.execute("UPDATE public_usage SET stamp=?", (now() - 86400001,))
    assert visitor.post(url + "/api/assets", content=b"ab").status_code == 200
    with site.db() as db:
        assert db.execute("SELECT sum(size) FROM public_usage").fetchone()[0] == 2
    post(c, "link", page=pid, role=0)
    response = visitor.get(url + "/")
    assert response.status_code == 410 and "已失效" in response.text and pid not in response.text


def test_assignment_notifications_follow_current_access(server):
    app, c, _ = server
    member = add(app, c, "ann")
    person = post(member, "sync")["user"]["id"]
    pid, did, row, _ = group_db(c, post(c, "sync")["user"]["id"])
    a = post(c, "sync")
    p = a["doc"]["pages"][row]
    p["props"]["assignee"] = [person]
    commit(c, a, {row: p})
    assert not post(member, "feed")["inbox"]
    post(c, "grant", page=pid, target=person, role=1)
    for ids in ([], [person], [person]):
        a = post(c, "sync")
        p = a["doc"]["pages"][row]
        p["props"]["assignee"] = ids
        p["props"]["body"] += "!"
        commit(c, a, {row: p})
    assigned = [n for n in post(member, "feed")["inbox"] if n["kind"] == "assigned"]
    assert len(assigned) == 1 and assigned[0]["pid"] == row
    key = assigned[0]["id"]
    for seen in (True, False):
        feed = post(member, "inbox", id=key, seen=seen)["inbox"]
        assert bool(next(n["seen"] for n in feed if n["id"] == key)) == seen
    post(c, "grant", page=pid, target=person, role=0)
    assert not post(member, "feed")["inbox"]


def test_comment_anchor_repeated_unicode_and_collision(server):
    app, c, _ = server
    a = post(c, "sync")
    pid = a["doc"]["home"]
    p = a["doc"]["pages"][pid]
    b = p["blocks"][0]
    b["html"] = "📚 第一个<strong>测试</strong>，第二个<b>测试</b>。"
    commit(c, a, {pid: p})
    guest = add(app, c, "reader", "guest", pid, 2)
    pos = "📚 第一个测试，第二个测试。".rindex("测试")
    params = dict(page=pid, block=b["id"], body="第二个位置", quote="测试", replacement="验收")
    post(guest, "comment", 409, **params)
    chosen = post(guest, "comment", **params, offset=pos)["id"]
    a = post(c, "sync")
    p = a["doc"]["pages"][pid]
    p["blocks"][0]["html"] = "开头" + p["blocks"][0]["html"]
    commit(c, a, {pid: p})
    assert post(guest, "discussion", page=pid)["items"][0]["offset"] == pos + 2
    post(c, "review", page=pid, id=chosen, accept=True)
    a = post(c, "sync")
    p = a["doc"]["pages"][pid]
    assert p["blocks"][0]["html"] == "开头📚 第一个<strong>测试</strong>，第二个<b>验收</b>。"
    conflict = post(guest, "comment", **params)["id"]
    p["blocks"][0]["html"] = "开头📚 第一个已修改，第二个验收。"
    commit(c, a, {pid: p})
    post(c, "review", 409, page=pid, id=conflict, accept=True)
    assert post(guest, "discussion", page=pid)["items"][-1]["offset"] is None


def test_comment_spans_repeated_text_replies_and_stale_suggestions(server):
    app, owner, _ = server
    quote = "潮汐📚时间"
    prefix = quote + "，第二处"
    p = make_page("评论回归")
    pid = p["id"]
    first = make_block(content=prefix + quote + "。")

    def save(*blocks):
        p["blocks"] = list(blocks)
        commit(owner, post(owner, "sync"), {pid: p})

    save(first)
    guest = add(app, owner, "commenter", "guest", pid, 2)
    fields = {"page": pid, "block": first["id"], "quote": quote, "offset": len(prefix), "body": "第二处"}
    cid = post(guest, "comment", **fields)["id"]
    reply = post(owner, "comment", page=pid, parent=cid, body="原讨论")["id"]
    proposal = post(guest, "comment", **fields, replacement="建议")["id"]

    def entries():
        return {r["id"]: r for r in post(guest, "discussion", page=pid)["items"]}

    left = dict(first, html=prefix + "<b>潮汐</b>")
    mid = make_block(content="📚")
    tail = make_block(content="时间。")
    save(left, mid, tail)
    thread = entries()
    assert thread[cid]["offset"] is None
    assert thread[cid]["parts"] == [
        {"bid": first["id"], "offset": len(prefix), "length": 2},
        {"bid": mid["id"], "offset": 0, "length": 1},
        {"bid": tail["id"], "offset": 0, "length": 2},
    ]
    assert thread[proposal]["offset"] is None and "parts" not in thread[proposal]
    assert thread[proposal]["proposal"] is None and thread[proposal]["quote"] != quote
    post(owner, "review", 409, page=pid, accept=True, id=proposal)
    left["html"] = "新增前缀" + left["html"]
    save(left, mid, tail)
    assert entries()[cid]["parts"][0]["offset"] == len(prefix) + 4
    whole = dict(first, html="新增前缀" + first["html"])
    save(whole)
    assert entries()[cid]["offset"] == len(prefix) + 4
    split = make_block(content=quote + "。")
    save(dict(first, html="新增前缀" + prefix), split)
    thread = entries()
    assert thread[cid]["bid"] == thread[reply]["bid"] == split["id"]
    assert thread[cid]["offset"] == 0
    save(whole)
    assert entries()[cid]["offset"] == len(prefix) + 4
    save(left, mid, tail)
    save(left, dict(mid, id=uid()), tail)
    stale = entries()[cid]
    assert stale["offset"] is None and "parts" not in stale
    assert entries()[reply]["body"] == "原讨论"


def test_comment_does_not_move_to_duplicate_across_columns(server):
    _, owner, _ = server
    p = make_page("独立两栏")
    pid = p["id"]
    left = make_block(content="重复重复", columns="g", side=0)
    right = make_block(content="右", columns="g", side=1)
    p["blocks"] = [left, right]
    commit(owner, post(owner, "sync"), {pid: p})
    post(
        owner,
        "comment",
        page=pid,
        block=left["id"],
        quote="重复",
        offset=2,
        body="第二处",
    )
    p["blocks"] = [
        dict(left, html="重复"),
        make_block(content="重复", columns="g", side=1),
        right,
    ]
    commit(owner, post(owner, "sync"), {pid: p})
    item = post(owner, "discussion", page=pid)["items"][0]
    assert item["offset"] is None and "parts" not in item
    assert item["body"] == "第二处"


def test_split_comment_protects_hidden_tail_on_revocation_and_detach(server):
    app, owner, _ = server
    p = make_page("非公开引用")
    pid = p["id"]
    hidden = make_page("隐私后段")
    ref = f'<a href="#/{hidden["id"]}">隐私后段</a>'
    left = make_block(content="开头" + ref)
    p["blocks"] = [left]
    commit(owner, post(owner, "sync"), {pid: p, hidden["id"]: hidden})
    guest = add(app, owner, "reader", "guest", pid, 4)
    user = post(guest, "sync")["user"]["id"]
    post(owner, "grant", page=hidden["id"], role=1, target=user)
    comment = {"page": pid, "block": left["id"], "quote": "开头隐私后段", "offset": 0, "body": "可见讨论"}
    post(guest, "comment", **comment)
    suggestion = post(owner, "comment", **comment, replacement="保密建议")["id"]
    tail = make_block(content=ref)
    p["blocks"] = [dict(left, html="开头"), tail]
    commit(owner, post(owner, "sync"), {pid: p})

    def visible():
        return post(guest, "discussion", page=pid)["items"][0]

    def check_hidden():
        item = visible()
        assert item["body"] == "可见讨论"
        assert "隐私后段" not in str(item) and "parts" not in item and item["offset"] is None
        rows = post(guest, "discussion", page=pid)["items"]
        assert "保密建议" not in str(rows) and "隐私后段" not in str(rows)

    assert len(visible()["parts"]) == 2
    post(owner, "grant", page=hidden["id"], role=0, target=user)
    check_hidden()
    assert len(post(owner, "discussion", page=pid)["items"][0]["parts"]) == 2
    post(guest, "review", 409, page=pid, accept=True, id=suggestion)
    post(owner, "grant", page=hidden["id"], role=1, target=user)
    assert len(visible()["parts"]) == 2
    post(owner, "grant", page=hidden["id"], role=0, target=user)
    check_hidden()
    tail["html"] = ref.replace("隐私后段", "后段改名")
    commit(owner, post(owner, "sync"), {pid: p})
    check_hidden()
    post(owner, "grant", page=pid, role=0, target=user)
    post(guest, "discussion", 403, page=pid)


def test_comment_span_keeps_concurrent_edits_and_rejects_missing_paragraphs(server):
    app, owner, _ = server
    page = make_page("并发拆段")
    pid = page["id"]
    a = make_block(content="星念写作")
    b = make_block(content="末段")
    page["blocks"] = [a, b]
    commit(owner, post(owner, "sync"), {pid: page})
    peer = add(app, owner, "peerreview", "guest", pid, 4)
    post(
        owner,
        "comment",
        page=pid,
        block=a["id"],
        quote="星念写作",
        offset=0,
        body="讨论正文",
    )
    first, second = post(owner, "sync"), post(peer, "sync")
    theirs = second["doc"]["pages"][pid]
    right = make_block(content="写作")
    page["blocks"] = [dict(a, html="星念"), right, b]
    commit(owner, first, {pid: page})
    theirs["blocks"][1]["html"] = "协作编辑末段"
    commit(peer, second, {pid: theirs})
    assert len(post(peer, "discussion", page=pid)["items"][0]["parts"]) == 2
    current = post(owner, "sync")
    doc = current["doc"]["pages"][pid]
    assert doc["blocks"][-1]["html"] == "协作编辑末段"
    doc["blocks"].insert(1, make_block(content=""))
    commit(owner, current, {pid: doc})
    for who in (owner, peer):
        stale = post(who, "discussion", page=pid)["items"][0]
        assert stale["offset"] is None and "parts" not in stale and stale["body"] == "讨论正文"
        assert "星念写作" not in str(stale)
        assert post(who, "sync")["doc"]["pages"][pid]["blocks"][-1]["html"] == "协作编辑末段"


@pytest.mark.parametrize("operation", ["join", "split"])
def test_expired_suggestion_retains_thread_after_block_move_and_reauthorization(server, operation):
    app, owner, _ = server
    p = make_page("建议保留讨论")
    pid = p["id"]
    quote, replacement = "旧引文", "建议替换"
    left = make_block(content="📚前段。")
    right = make_block(content=quote + "。")
    whole = dict(left, html=left["html"] + right["html"])
    before, after = ([left, right], [whole]) if operation == "join" else ([whole], [left, right])

    def save(blocks):
        p["blocks"] = blocks
        commit(owner, post(owner, "sync"), {pid: p})

    save(before)
    peer = add(app, owner, "proposalpeer", "guest", pid, 4)
    user = post(peer, "sync")["user"]["id"]
    root = post(
        peer, "comment", page=pid, block=before[-1]["id"], quote=quote,
        offset=before[-1]["html"].index(quote), replacement=replacement, body="保留讨论",
    )["id"]
    reply = post(owner, "comment", page=pid, parent=root, body="保留回复")["id"]
    save(after)

    def check(actor, target=None):
        entries = {row["id"]: row for row in post(actor, "discussion", page=pid)["items"]}
        assert {root, reply} == set(entries)
        item = entries[root]
        assert item["bid"] == entries[reply]["bid"]
        assert item["bid"] in {b["id"] for b in p["blocks"]}
        if target is not None:
            assert item["bid"] == target
        assert item["body"] == "保留讨论" and entries[reply]["body"] == "保留回复"
        assert entries[reply]["parent"] == root
        assert item["offset"] is None and "parts" not in item and item["proposal"] is None
        assert quote not in str(entries) and replacement not in str(entries)
        post(actor, "review", 409, page=pid, accept=True, id=root)
        assert post(actor, "sync")["doc"]["pages"][pid]["blocks"] == p["blocks"]

    for actor in (owner, peer):
        check(actor, after[-1]["id"])
    post(owner, "grant", page=pid, role=0, target=user)
    post(peer, "discussion", 403, page=pid)
    post(peer, "review", 403, page=pid, accept=True, id=root)
    post(owner, "grant", page=pid, role=4, target=user)
    check(peer, after[-1]["id"])
    # Replay the inverse page change and redo. No stale position can become
    # valid again, even when the old paragraph ID and exact text reappear.
    for blocks in (before, after):
        save(blocks)
        check(owner)
        check(peer)


def test_detached_comment_survives_a_proven_join(server):
    app, owner, _ = server
    p = make_page("失效讨论")
    pid = p["id"]
    left = make_block(content="相同片段，")
    right = make_block(content="相同片段")

    def save(*blocks):
        p["blocks"] = list(blocks)
        commit(owner, post(owner, "sync"), {pid: p})

    save(left, right)
    peer = add(app, owner, "peerreview", "guest", pid, 4)
    root = post(peer, "comment", page=pid, block=right["id"], quote="相同片段", offset=0, body="保留讨论")[
        "id"
    ]
    reply = post(owner, "comment", page=pid, parent=root, body="保留回复")["id"]
    changed = dict(right, html="已经改写")
    joined = dict(left, html=left["html"] + changed["html"])
    for blocks in ([left, changed], [joined], [left, changed], [joined]):
        save(*blocks)
        for who in (owner, peer):
            rows = {r["id"]: r for r in post(who, "discussion", page=pid)["items"]}
            assert set(rows) == {root, reply}
            assert rows[root]["body"] == "保留讨论" and rows[reply]["body"] == "保留回复"
            assert rows[root]["bid"] == rows[reply]["bid"] in {b["id"] for b in blocks}
            assert rows[root]["offset"] is None and "parts" not in rows[root]
            assert "相同片段" not in str(rows)


@pytest.mark.parametrize("placement", ["after", "before", "middle", "both"])
def test_visible_duplicate_comment_across_redaction(server, placement):
    app, owner, _ = server
    p, hidden = make_page("公开文字"), make_page("不可见")
    pid = p["id"]
    quote, label = "潮汐时间", "无权限的页面"
    secret = "长🌊" + quote + "私密"
    ref = f'<a href="#/{hidden["id"]}"><b>{secret}</b></a>'
    first, second = "📚" + quote + "，", "第二处" + quote + "。"
    pre = ref if placement in ("before", "both") else ""
    mid = ref if placement == "middle" else ""
    tail = ref if placement in ("after", "both") else ""
    raw = pre + first + mid + second + tail
    markup = pre + first + mid + second.replace(quote, "<strong>" + quote + "</strong>") + tail
    b = make_block(content=markup)
    p["blocks"] = [b]
    commit(owner, post(owner, "sync"), {pid: p, hidden["id"]: hidden})
    guest = add(app, owner, "editorpeer", "guest", pid, 4)
    expected = len((pre + first + mid).replace(ref, secret) + "第二处")
    visible = len((pre + first + mid).replace(ref, label) + "第二处")
    args = {"page": pid, "block": b["id"], "quote": quote, "offset": visible, "body": "第二次出现"}
    cid = post(guest, "comment", **args)["id"]
    suggestion = post(guest, "comment", **args, replacement="经确认")["id"]
    for who, at in [(owner, expected), (guest, visible)]:
        rows = {r["id"]: r for r in post(who, "discussion", page=pid)["items"]}
        for key in (cid, suggestion):
            assert rows[key]["offset"] == at and rows[key]["quote"] == quote
        assert rows[suggestion]["proposal"]["text"] == "经确认"
        assert secret not in str(rows)
    reviewer = guest if placement in ("after", "middle") else owner
    post(reviewer, "review", page=pid, accept=True, id=suggestion)
    after = post(owner, "sync")["doc"]["pages"][pid]["blocks"][0]["html"]
    assert text_of(after) == (pre + first + mid + second.replace(quote, "经确认") + tail).replace(ref, secret)
    assert text_of(after).count(secret) == raw.count(ref)


def test_protected_selection_is_never_mapped_to_matching_visible_text(server):
    app, owner, _ = server
    p, hidden = make_page("普通文字"), make_page("私密")
    pid = p["id"]
    label = "无权限的页面"
    prefix = "📚可见"
    private = f'<a href="#/{hidden["id"]}">{label}</a>'
    b = make_block(content=prefix + private + "可见" + label)
    p["blocks"] = [b]
    commit(owner, post(owner, "sync"), {pid: p, hidden["id"]: hidden})
    peer = add(app, owner, "protectedpeer", "guest", pid, 4)
    for start, quote in [(len(prefix), label), (1, "可见" + label), (len(prefix) + 1, label[1:])]:
        fields = {"page": pid, "block": b["id"], "quote": quote, "offset": start, "body": "普通讨论"}
        cid = post(owner, "comment", **fields, replacement="不可见建议")["id"]
        item = next(r for r in post(peer, "discussion", page=pid)["items"] if r["id"] == cid)
        assert item["offset"] is None and item["proposal"] is None and "parts" not in item
        assert item["quote"] == "受保护的内容" and "不可见建议" not in str(item)
        post(peer, "review", 409, page=pid, id=cid, accept=True)
        post(peer, "comment", 409, **fields)
    assert post(owner, "sync")["doc"]["pages"][pid]["blocks"] == [b]


def test_duplicate_comment_preserves_entities_and_exact_visible_boundaries(server):
    app, owner, _ = server
    p, hidden = make_page("保留边界"), make_page("不可见")
    pid = p["id"]
    quote = "🌊&星"
    secret = "机密里的🌊&星"
    ref = f'<a data-ref="{hidden["id"]}"><em>机密里的🌊&amp;星</em></a>'
    marked = "<strong>🌊</strong>&amp;星"
    b = make_block(content=marked + ref + marked + "<br>结束")
    p["blocks"] = [b]
    commit(owner, post(owner, "sync"), {pid: p, hidden["id"]: hidden})
    peer = add(app, owner, "boundarypeer", "guest", pid, 4)
    label = "无权限的页面"
    for at, raw in [(0, 0), (len(quote + label), len(quote + secret))]:
        cid = post(peer, "comment", page=pid, block=b["id"], quote=quote, offset=at, body="边界")["id"]
        for who, position in [(peer, at), (owner, raw)]:
            item = next(r for r in post(who, "discussion", page=pid)["items"] if r["id"] == cid)
            assert item["offset"] == position and item["quote"] == quote
    # A stale explicit offset must not silently pick the sole remaining match.
    post(peer, "comment", 409, page=pid, block=b["id"], quote="结束", offset=1, body="错误位置")
    cid = post(
        owner, "comment", page=pid, block=b["id"], quote=quote, offset=len(quote + "机密里的"), body="隐藏"
    )["id"]
    hidden_item = next(r for r in post(peer, "discussion", page=pid)["items"] if r["id"] == cid)
    assert hidden_item["offset"] is None and hidden_item["quote"] == "受保护的内容"
    assert secret not in str(post(peer, "discussion", page=pid))


@pytest.mark.parametrize("private_first", [True, False])
def test_deleted_private_occurrence_cannot_attach_to_a_visible_duplicate(server, private_first):
    app, owner, _ = server
    p, hidden = make_page("同名残句"), make_page("隐私")
    pid = p["id"]
    quote = "潮汐时间"
    ref = f'<a href="#/{hidden["id"]}">{quote}</a>'
    b = make_block(content=(ref + quote if private_first else quote + ref))
    p["blocks"] = [b]
    commit(owner, post(owner, "sync"), {pid: p, hidden["id"]: hidden})
    peer = add(app, owner, "leftover", "guest", pid, 4)
    cid = post(
        owner,
        "comment",
        page=pid,
        block=b["id"],
        quote=quote,
        body="讨论",
        offset=0 if private_first else len(quote),
        replacement="不可见建议",
    )["id"]
    for remaining in [None, quote]:
        if remaining:
            p["blocks"] = [dict(b, html=remaining)]
            commit(owner, post(owner, "sync"), {pid: p})
        item = post(peer, "discussion", page=pid)["items"][0]
        assert item["offset"] is None and item["proposal"] is None
        assert item["quote"] != quote and "不可见建议" not in str(item)
        post(peer, "review", 409, page=pid, id=cid, accept=True)


def test_identical_link_label_with_another_target_cannot_revive_a_suggestion(server):
    app, owner, _ = server
    p, private, shared = make_page("正文"), make_page("私有目标"), make_page("公开目标")
    pid = p["id"]
    quote = "相同标题"
    ref = f'<a href="#/{private["id"]}">{quote}</a>'
    b = make_block(content=ref)
    p["blocks"] = [b]
    commit(owner, post(owner, "sync"), {pid: p, private["id"]: private, shared["id"]: shared})
    peer = add(app, owner, "changedtarget", "guest", pid, 4)
    user = post(peer, "sync")["user"]["id"]
    post(owner, "grant", page=shared["id"], role=1, target=user)
    cid = post(
        owner, "comment", page=pid, block=b["id"], body="讨论", quote=quote, offset=0, replacement="原建议"
    )["id"]
    # Editing outside the original reference preserves the precise location.
    b["html"] = "📚" + ref
    commit(owner, post(owner, "sync"), {pid: p})
    assert post(owner, "discussion", page=pid)["items"][0]["offset"] == 1
    for target in (shared, private):
        if target is private:
            post(owner, "grant", page=private["id"], role=1, target=user)
        b["html"] = "📚" + ref.replace(private["id"], target["id"])
        commit(owner, post(owner, "sync"), {pid: p})
        for actor in (owner, peer):
            item = post(actor, "discussion", page=pid)["items"][0]
            assert item["offset"] is None and item["proposal"] is None and item["body"] == "讨论"
            assert item["quote"] != quote and "原建议" not in str(item)
            post(actor, "review", 409, page=pid, id=cid, accept=True)


def test_public_comment_uses_visible_offsets_around_a_redacted_person(server):
    app, owner, _ = server
    head = post(owner, "sync")
    person = head["user"]["id"]
    p = make_page("匿名阅读")
    pid = p["id"]
    quote, label, name = "公开段", "工作区成员", "@真实用户名"
    b = make_block(content=f'{quote}<span data-person="{person}">{name}</span>{quote}')
    p["blocks"] = [b]
    commit(owner, head, {pid: p})
    visitor, path, _ = public(app, owner, pid)
    post(
        visitor,
        "comment",
        path=path,
        page=pid,
        block=b["id"],
        body="访客讨论",
        quote=quote,
        offset=len(quote + label),
    )
    guest = post(visitor, "discussion", page=pid, path=path)["items"][0]
    assert guest["offset"] == len(quote + label) and guest["quote"] == quote
    assert name not in str(guest) and person not in str(guest)
    assert post(owner, "discussion", page=pid)["items"][0]["offset"] == len(quote + name)
    post(
        visitor,
        "comment",
        409,
        path,
        page=pid,
        block=b["id"],
        body="受保护内容",
        quote=label,
        offset=len(quote),
    )


def test_preflight_public_scope_and_concurrent_change(server):
    app, c, site = server
    a = post(c, "sync")
    pid, did, yes, no = group_db(c, a["user"]["id"])
    a = post(c, "sync")
    child = make_page("继承", pid)
    secret = make_page("额外限制", pid)
    media = c.post("/api/assets", content=b"abc").json()
    child["blocks"].append(make_block("file", media=dict(asset=media["id"], name="示例.txt")))
    commit(c, a, {child["id"]: child, secret["id"]: secret})
    post(c, "inherit", page=secret["id"], on=False)
    options = dict(page=pid, role=4)
    root = post(c, "public-preview", **options)
    assert root["total"] == root["missing"] == 1 and root["files"] == root["databases"] == 0
    options.update(records=True, children=True)
    all = post(c, "public-preview", **options)
    assert (
        all["total"] == 4
        and all["children"] == 1
        and all["databases"] == 1
        and all["records"] == 2
        and all["files"] == 1
    )
    assert post(c, "sharing", page=pid)["public"] is None
    with site.db() as db:
        assert db.execute("SELECT COUNT(*) FROM users WHERE kind='anonymous'").fetchone()[0] == 0
    a = post(c, "sync")
    another = make_page("新子页面", pid)
    commit(c, a, {another["id"]: another})
    post(c, "link", 409, scopeHash=all["scopeHash"], **options)
    assert post(c, "sharing", page=pid)["public"] is None
    details = post(c, "public-preview", **options)
    post(c, "link", scopeHash=details["scopeHash"], **options)
    _, _, state = public(app, c, pid, records=True, children=True)
    assert len(state["doc"]["pages"]) == details["total"] == 5


def test_sidebar_layout_belongs_to_one_account_and_filters_revoked_pins(server):
    app, owner, _ = server
    peer = add(app, owner, "sidebar-peer")
    member = post(peer, "sync")["user"]["id"]
    pid = post(owner, "sync")["doc"]["home"]
    tabs = [dict(id="home", name="主页", shortcuts=["library", "page:" + pid],
                 sections=["shared", "recent"], options={"shared": {"limit": 5, "source": "mine"}})]
    post(peer, "sidebar-save", 403, version=0, tabs=tabs)
    post(owner, "grant", page=pid, target=member, role=1)
    layout = post(peer, "sidebar-save", version=0, tabs=tabs)
    assert layout["version"] == 1
    assert post(peer, "sync")["sidebar"] == layout
    assert post(owner, "sync")["sidebar"] is None
    conflict = post(peer, "sidebar-save", 409, version=0, tabs=tabs)
    assert conflict["sidebar"] == layout
    assert conflict["access"] == post(peer, "sync")["access"]
    assert "doc" not in conflict
    post(peer, "sidebar-save", 422, version=1, tabs=tabs * 2)
    post(peer, "sidebar-save", 422, version=1, tabs=[dict(tabs[0], sections=["unknown"])])
    post(owner, "grant", page=pid, target=member, role=0)
    revoked = post(peer, "sync")
    assert pid not in revoked["doc"]["pages"]
    assert revoked["sidebar"]["tabs"][0]["shortcuts"] == ["library"]
    conflict = post(peer, "sidebar-save", 409, version=0, tabs=[dict(tabs[0], shortcuts=[])])
    assert conflict["access"] == revoked["access"]
    assert conflict["sidebar"] == revoked["sidebar"]
    assert pid not in str(conflict)


def test_shared_area_tracks_direct_grants_links_and_return_to_private(server):
    app, owner, _ = server
    peer = add(app, owner, "sharing-peer")
    account_id = post(peer, "sync")["user"]["id"]
    state = post(owner, "sync")
    pid = state["doc"]["home"]
    assert state["areas"][pid] == "mine"
    child = make_page("独立授权子页面", pid)
    commit(owner, state, {child["id"]: child})
    post(owner, "grant", page=pid, target=account_id, role=1)
    post(owner, "grant", page=child["id"], target=account_id, role=2)
    mine = post(owner, "sync")
    theirs = post(peer, "sync")
    assert mine["areas"][pid] == theirs["areas"][pid] == "shared"
    assert pid in mine["outgoing"] and pid not in theirs["outgoing"]
    assert post(peer, "my-access", page=pid)["role"] == 1
    post(peer, "request", page=pid, edit=True)
    post(peer, "request", page=pid, edit=True)
    assert post(owner, "sharing", page=pid)["editRequests"] == [account_id]
    post(owner, "dismiss-request", page=pid, target=account_id)
    assert not post(peer, "my-access", page=pid)["pending"]
    assert post(peer, "sync")["roles"][pid] == 1
    post(peer, "make-private", 403, page=pid, access=mine["access"])
    post(owner, "grant", page=pid, target=account_id, role=0)
    assert post(owner, "sync")["areas"][pid] == "mine"
    guest, path, public_state = public(app, owner, pid, days=7)
    assert "sidebar" not in public_state and "outgoing" not in public_state
    post(guest, "sidebar-save", 403, path=path, version=0, tabs=[])
    link = post(owner, "sharing", page=pid)["public"]
    assert post(owner, "sync")["areas"][pid] == "shared"
    post(owner, "link", page=pid, role=1, rotate=True, keepExpiry=True)
    new_link = post(owner, "sharing", page=pid)["public"]
    assert new_link["expires"] == link["expires"] and new_link["code"] != link["code"]
    assert guest.get(path + "/").status_code == 410
    post(owner, "grant", page=pid, target=account_id, role=4)
    post(owner, "make-private", 409, page=pid, access=mine["access"])
    post(owner, "make-private", page=pid, access=post(owner, "sync")["access"])
    after = post(owner, "sync")
    assert after["areas"][pid] == "mine" and pid not in after["published"]
    assert guest.get("/s/" + new_link["code"] + "/").status_code == 410
    received = post(peer, "sync")
    assert pid not in received["doc"]["pages"]
    assert received["doc"]["pages"][child["id"]]["parent"] is None
    assert received["roles"][child["id"]] == 2


def test_make_private_clears_requests_and_sharing_reports_pending_invites(server):
    app, owner, _ = server
    peer = add(app, owner, "pending-peer")
    peer_id = post(peer, "sync")["user"]["id"]
    pid = post(owner, "sync")["doc"]["home"]
    post(owner, "grant", page=pid, target=peer_id, role=1)
    post(peer, "request", page=pid, edit=True)
    post(owner, "invite", page=pid, kind="guest", role=1, minutes=60)
    meta = post(owner, "sharing", page=pid)
    assert meta["requests"] == [peer_id] and meta["editRequests"] == [peer_id]
    assert meta["hasInvites"] is True
    post(owner, "make-private", page=pid, access=meta["access"])
    after = post(owner, "sharing", page=pid)
    assert after["grants"] == {} and after["requests"] == [] and after["editRequests"] == []
    assert after["hasInvites"] is False


def test_unjoined_sharing_subject_is_not_a_login_failure(server):
    app, owner, _ = server
    manager = add(app, owner, "co-manager")
    mid = post(manager, "sync")["user"]["id"]
    page = post(owner, "sync")["doc"]["home"]
    post(owner, "grant", page=page, target=mid, role=5)
    for visibility in ("open", "closed", "private"):
        group = post(owner, "space", name=visibility, kind="group", visibility=visibility)["id"]
        post(manager, "grant", 403, page=page, target=group, role=2, onlyIfAbsent=True)
        post(owner, "grant", page=page, target=group, role=4)
        for level in (0, 1, 5):
            post(manager, "grant", 403, page=page, target=group, role=level)
            assert post(owner, "sharing", page=page)["grants"][group] == 4
        post(owner, "membership", id=group, user=mid, role=1)
        post(manager, "grant", page=page, target=group, role=2)
        assert post(owner, "sharing", page=page)["grants"][group] == 2
        post(owner, "membership", id=group, user=mid, role=0)
        post(manager, "grant", 403, page=page, target=group, role=0)
        assert post(owner, "sharing", page=page)["grants"][group] == 2
        post(owner, "grant", page=page, target=group, role=0)
    assert post(manager, "sync")["user"]["id"] == mid
    assert post(owner, "sharing", page=page)["grants"] == {mid: 5}


@pytest.mark.parametrize("action", ["grant", "preview", "transfer"])
def test_disabled_sharing_recipient_does_not_expire_sender(server, action):
    app, owner, _ = server
    peer = add(app, owner, "former-peer")
    uid = post(peer, "sync")["user"]["id"]
    before = post(owner, "sync")
    page = before["doc"]["home"]
    post(owner, "disable", user=uid, disabled=True)
    post(owner, action, 403, page=page, target=uid, role=1)
    latest = post(owner, "sharing", page=page)
    assert latest["owner"] == before["user"]["id"] and uid not in latest["grants"]
    post(peer, "sync", 401)


def test_disabled_user_is_removed_from_shared_area_and_sharing_list(server):
    app, owner, site = server
    peer = add(app, owner, "disabled-peer")
    peer_id = post(peer, "sync")["user"]["id"]
    pid = post(owner, "sync")["doc"]["home"]
    post(owner, "grant", page=pid, target=peer_id, role=1)
    post(peer, "request", page=pid, edit=True)
    assert post(owner, "sync")["areas"][pid] == "shared"
    post(owner, "disable", user=peer_id, disabled=True)
    synced = post(owner, "sync")
    assert synced["areas"][pid] == "mine" and pid not in synced["outgoing"]
    meta = post(owner, "sharing", page=pid)
    assert meta["grants"] == {} and meta["requests"] == []
    # Even if a legacy disabled-user ACL row exists, outgoing and sharing ignore it.
    with site.db(True) as db:
        db.execute("INSERT INTO acl VALUES(?,?,?)", (pid, peer_id, 1))
        db.execute("INSERT INTO requests VALUES(?,?,?)", (pid, peer_id, 1))
    synced = post(owner, "sync")
    assert synced["areas"][pid] == "mine" and pid not in synced["outgoing"]
    meta = post(owner, "sharing", page=pid)
    assert meta["grants"] == {} and meta["requests"] == []


def test_team_space_subpage_stays_in_space_when_shared_or_published(server):
    app, owner, _ = server
    teammate = add(app, owner, "space-teammate")
    outsider = add(app, owner, "space-outsider")
    teammate_id = post(teammate, "sync")["user"]["id"]
    outsider_id = post(outsider, "sync")["user"]["id"]
    sid = post(owner, "space", name="工程团队", kind="space", visibility="private", role=4)["id"]
    post(owner, "membership", id=sid, user=teammate_id, role=4)
    state = post(owner, "sync")
    root_id = state["doc"]["home"]
    post(owner, "move-space", page=root_id, space=sid)
    state = post(owner, "sync")
    child = make_page("接口设计", root_id)
    grand = make_page("鉴权细节", child["id"])
    commit(owner, state, {child["id"]: child, grand["id"]: grand})
    assert post(owner, "sync")["areas"][child["id"]] == sid
    assert post(teammate, "sync")["areas"][child["id"]] == sid
    post(owner, "grant", page=child["id"], target=outsider_id, role=1)
    public(app, owner, child["id"], days=7)
    owner_sync = post(owner, "sync")
    assert owner_sync["areas"][root_id] == sid
    assert owner_sync["areas"][child["id"]] == sid
    assert owner_sync["areas"][grand["id"]] == sid
    assert child["id"] in owner_sync["published"]
    teammate_sync = post(teammate, "sync")
    assert teammate_sync["areas"][child["id"]] == sid
    assert teammate_sync["areas"][grand["id"]] == sid
    outsider_sync = post(outsider, "sync")
    assert outsider_sync["areas"][child["id"]] == "shared"
    assert outsider_sync["areas"][grand["id"]] == "shared"
    post(owner, "inherit", page=child["id"], on=False)
    assert post(owner, "sync")["areas"][child["id"]] == "shared"
    assert child["id"] not in post(teammate, "sync")["doc"]["pages"]
    post(owner, "make-private", page=child["id"], access=post(owner, "sync")["access"])
    assert post(owner, "sync")["areas"][child["id"]] == "mine"


def test_notification_preferences_and_archive_read(server):
    app, owner, _ = server
    teammate = add(app, owner, "notify-teammate")
    teammate_sync = post(teammate, "sync")
    teammate_id = teammate_sync["user"]["id"]
    assert teammate_sync["notifyPrefs"]["mentions"] is True
    assert teammate_sync["notifyPrefs"]["comments"] is True

    state = post(owner, "sync")
    root_id = state["doc"]["home"]
    post(owner, "grant", page=root_id, target=teammate_id, role=4)

    # Disable mention notifications for teammate
    res = post(teammate, "notify-prefs", prefs={"mentions": False})
    assert res["notifyPrefs"]["mentions"] is False
    assert post(teammate, "me")["notifyPrefs"]["mentions"] is False

    # Owner mentions teammate in a comment -> suppressed (only initial "shared" notice exists)
    post(owner, "comment", page=root_id, body="@notify-teammate 请看这里")
    mentions_after_off = [n for n in post(teammate, "feed")["inbox"] if n["kind"] == "mention"]
    assert len(mentions_after_off) == 0

    # Re-enable mentions -> subsequent mention arrives
    post(teammate, "notify-prefs", prefs={"mentions": True})
    post(owner, "comment", page=root_id, body="@notify-teammate 再次提醒")
    mentions = [n for n in post(teammate, "feed")["inbox"] if n["kind"] == "mention"]
    assert len(mentions) == 1
    assert mentions[0]["seen"] == 0
    assert mentions[0]["archived"] == 0

    # Mark all read, then add a new unread mention
    post(teammate, "inbox", id="all")
    post(owner, "comment", page=root_id, body="@notify-teammate 第三条未读")
    before = post(teammate, "feed")["inbox"]
    assert len(before) == 3

    # Archive only read notifications (2 read archived, 1 unread remains active)
    after = post(teammate, "inbox", archiveRead=True)["inbox"]
    archived = [n for n in after if n["archived"]]
    active = [n for n in after if not n["archived"]]
    assert len(archived) == 2 and all(n["seen"] == 1 for n in archived)
    assert len(active) == 1 and active[0]["seen"] == 0

    # Sidebar layout accepts the new templates shortcut
    saved = post(teammate, "sidebar-save", version=0, tabs=[
        dict(id="home", name="主页", shortcuts=["add", "templates"], sections=["recent"], options={})
    ])
    assert "templates" in saved["tabs"][0]["shortcuts"]


def test_upcoming_reminder_returns_id_and_can_be_cancelled(server):
    _app, owner, _ = server
    snap = post(owner, "sync")
    pid = snap["doc"]["home"]
    future = int(time.time() * 1000) + 3600_000
    post(owner, "reminder", page=pid, due=future, text="验收提醒事项")
    feed1 = post(owner, "feed")
    items = [x for x in feed1["upcoming"] if x["msg"] == "验收提醒事项"]
    assert len(items) == 1
    assert items[0].get("id"), "upcoming reminder must expose id for cancellation"
    post(owner, "inbox", id=items[0]["id"], archive=True)
    feed2 = post(owner, "feed")
    assert not [x for x in feed2["upcoming"] if x.get("id") == items[0]["id"]]

def test_sidebar_save_defaults_unlimited_for_private_and_shared_sections(server):
    app, owner, _ = server
    tabs = [
        dict(
            id="home",
            name="主页",
            shortcuts=["library"],
            sections=["recent", "favorite", "shared", "private", "spaces"],
            options={
                "private": {"sort": "edited"},
                "shared": {"source": "mine"},
                "favorite": {"sort": "title"},
                "spaces": {},
                "recent": {"sort": "default"},
            },
        )
    ]
    saved = post(owner, "sidebar-save", version=0, tabs=tabs)
    opts = saved["tabs"][0]["options"]
    assert opts["private"]["limit"] == 0
    assert opts["shared"]["limit"] == 0
    assert opts["favorite"]["limit"] == 0
    assert opts["spaces"]["limit"] == 0
    assert opts["recent"]["limit"] == 10


def test_editor_removing_an_incomplete_table_must_keep_the_source_and_hidden_rows(server):
    """Removing a visible entry must not create a partially trashed database."""
    app, owner, _ = server
    editor = add(app, owner, "shared-editor")
    user = post(editor, "me")["user"]["id"]
    pid, did, yes, no = group_db(owner, user)
    post(owner, "grant", page=pid, target=user, role=4)
    post(owner, "rules", page=pid, db=did, rules=dict(person="@creator", onlyAssigned=True, assigned=3))
    state = post(editor, "sync")
    doc = state["doc"]
    assert state["dbRoles"][did] == 4 and state["schemaLocked"][did]
    assert doc["dbs"][did]["order"] == []
    page = doc["pages"][pid]
    block = next(b for b in page["blocks"] if b.get("db") == did)
    pruned = dict(page, blocks=[b for b in page["blocks"] if b is not block])
    removed = dict(block=block, index=0, rows=[])
    table = dict(doc["dbs"][did], trash=555, removed=removed)
    # An older client could submit a cascade based on this partial view.
    denied = commit(editor, state, {pid: pruned}, {did: table}, status=403)
    assert yes not in str(denied) and no not in str(denied)
    unchanged = post(owner, "sync")["doc"]
    assert any(b.get("db") == did for b in unchanged["pages"][pid]["blocks"])
    assert not unchanged["dbs"][did].get("trash")
    # Removing the visible block alone keeps all underlying data intact.
    commit(editor, state, {pid: pruned})
    after = post(owner, "sync")["doc"]
    assert all(b.get("db") != did for b in after["pages"][pid]["blocks"])
    assert after["dbs"][did]["order"] == [yes, no]
    assert not after["dbs"][did].get("trash")
    assert all(not after["pages"][key].get("trash") for key in (yes, no))
    recovered = post(editor, "sync")
    assert yes not in str(recovered["doc"]) and no not in str(recovered["doc"])
    # The editor can undo the exact removal, without gaining permission to
    # create a new view or modify an existing one under these rules.
    from copy import deepcopy

    changed = deepcopy(page)
    next(b for b in changed["blocks"] if b.get("db") == did)["views"][0]["name"] = "Changed"
    commit(editor, recovered, {pid: changed}, status=403)
    commit(editor, recovered, {pid: page})
    saved = post(owner, "sync")["doc"]
    assert next(b for b in saved["pages"][pid]["blocks"] if b.get("db") == did) == block
    assert saved["dbs"][did]["order"] == [yes, no]
    # The previous author matters, even for an identical block.
    commit(owner, post(owner, "sync"), {pid: pruned})
    commit(editor, post(editor, "sync"), {pid: page}, status=403)


def linked_drag_fixture(server):
    app, owner, _ = server
    editor = add(app, owner, "linked-editor")
    user = post(editor, "me")["user"]["id"]
    source, did, a, b = group_db(owner, user)
    state = post(owner, "sync")
    pages = state["doc"]["pages"]
    view = dict(pages[source]["blocks"][-1]["views"][0], id=uid(), group="body")
    host = make_page("Dashboard")
    host["blocks"] = [make_block("database", db=did, linked=True, views=[view])]
    pages[b]["props"]["body"] = "Done"
    commit(owner, state, {host["id"]: host, b: pages[b]})
    return owner, editor, user, host["id"], source, did, a, b


def test_linked_record_drag_does_not_write_the_view_host(server):
    owner, editor, user, host, source, did, a, b = linked_drag_fixture(server)
    for host_role, db_role in [(1, 3), (2, 4), (1, 5)]:
        post(owner, "grant", page=host, target=user, role=host_role)
        post(owner, "grant", page=source, target=user, role=db_role)
        state = post(editor, "sync")
        pages = state["doc"]["pages"]
        table = state["doc"]["dbs"][did]
        assert state["dbRoles"][did] == db_role and state["roles"][host] == host_role
        assert pages[host]["locked"] and pages[host]["blocks"][0]["db"] == did
        assert table["order"] == [a, b]
        reverse = dict(table, order=[b, a])
        # Marking the host as updated rejects even a valid change of order.
        touched = dict(pages[host], updated=pages[host]["updated"] + 1)
        commit(editor, state, {host: touched}, {did: reverse}, status=403)
        assert post(owner, "sync")["doc"]["dbs"][did]["order"] == [a, b]
        commit(editor, state, dbs={did: reverse})
        moved = post(editor, "sync")
        assert moved["doc"]["dbs"][did]["order"] == [b, a]
        # Dragging back across a group boundary changes the record and the order together.
        row = moved["doc"]["pages"][a]
        group = "Open" if row["props"]["body"] == "Done" else "Done"
        commit(editor, moved, {a: dict(row, props=dict(row["props"], body=group))}, {did: table})
        after = post(editor, "sync")
        assert after["doc"]["dbs"][did]["order"] == [a, b]
        assert after["doc"]["pages"][a]["props"]["body"] == group
        for pid in (host, source, b):
            assert after["versions"]["pages"][pid] == state["versions"]["pages"][pid]


def test_linked_record_drag_respects_database_and_field_permissions(server):
    owner, editor, user, host, source, did, a, b = linked_drag_fixture(server)
    post(owner, "grant", page=host, target=user, role=4)
    post(owner, "grant", page=source, target=user, role=2)
    state = post(editor, "sync")
    reverse = dict(state["doc"]["dbs"][did], order=[b, a])
    commit(editor, state, dbs={did: reverse}, status=403)

    post(owner, "grant", page=source, target=user, role=4)
    post(owner, "rules", page=source, db=did, rules={"columns": {"body": {"default": 1}}})
    state = post(editor, "sync")
    assert "body" in state["readOnly"][did]
    row = state["doc"]["pages"][a]
    regroup = dict(row, props=dict(row["props"], body="Done"))
    commit(editor, state, {a: regroup}, {did: reverse}, status=403)
    saved = post(owner, "sync")["doc"]
    assert saved["dbs"][did]["order"] == [a, b] and saved["pages"][a] == row
    commit(editor, state, dbs={did: reverse})
    state = post(owner, "sync")
    assert state["doc"]["dbs"][did]["order"] == [b, a]
    commit(owner, state, dbs={did: dict(state["doc"]["dbs"][did], locked=True)})
    state = post(editor, "sync")
    commit(editor, state, dbs={did: dict(state["doc"]["dbs"][did], order=[a, b])}, status=403)
    assert post(owner, "sync")["doc"]["dbs"][did]["order"] == [b, a]


def test_content_host_skips_only_updated_and_cannot_change_view(server):
    owner, editor, user, host, source, did, a, b = linked_drag_fixture(server)
    post(owner, "grant", page=host, target=user, role=3)
    post(owner, "grant", page=source, target=user, role=3)
    state = post(editor, "sync")
    host_page = state["doc"]["pages"][host]
    assert host_page["locked"] and state["doc"]["pages"][source]["locked"]
    touched = dict(host_page, updated=host_page["updated"] + 1)
    reverse = dict(state["doc"]["dbs"][did], order=[b, a])
    commit(editor, state, {host: touched}, {did: reverse})
    after = post(editor, "sync")
    assert after["doc"]["dbs"][did]["order"] == [b, a]
    assert after["versions"]["pages"][host] == state["versions"]["pages"][host]
    touched["blocks"][0]["views"][0]["name"] = "Renamed"
    commit(editor, after, {host: touched}, status=403)


def test_source_page_lock_rechecks_inflight_property_edit_not_unrelated_linked_view(server):
    owner, editor, user, host, source, did, row_id, _ = linked_drag_fixture(server)
    for pid in (host, source):
        post(owner, "grant", page=pid, target=user, role=4)

    def set_lock(pid, locked):
        state = post(owner, "sync")
        commit(owner, state, {pid: dict(state["doc"]["pages"][pid], locked=locked)})

    def write(state, value, status):
        row = state["doc"]["pages"][row_id]
        commit(editor, state, {row_id: dict(row, props=dict(row["props"], body=value))}, status=status)

    set_lock(host, True)
    write(post(editor, "sync"), "first", 200)
    stale = post(editor, "sync")
    set_lock(source, True)
    write(stale, "not saved", 403)
    assert post(owner, "sync")["doc"]["pages"][row_id]["props"]["body"] == "first"
    set_lock(source, False)
    write(post(editor, "sync"), "last", 200)
    assert post(owner, "sync")["doc"]["pages"][row_id]["props"]["body"] == "last"


def test_locked_database_allows_row_only_change_but_locked_record_does_not(server):
    owner, editor, user, host, source, did, a, b = linked_drag_fixture(server)
    post(owner, "grant", page=host, target=user, role=1)
    post(owner, "grant", page=source, target=user, role=4)
    state = post(owner, "sync")
    commit(owner, state, dbs={did: dict(state["doc"]["dbs"][did], locked=True)})
    state = post(editor, "sync")
    row = state["doc"]["pages"][a]
    regroup = dict(row, props=dict(row["props"], body="Done"))
    reverse = dict(state["doc"]["dbs"][did], order=[b, a])
    commit(editor, state, {a: regroup}, {did: reverse}, status=403)
    saved = post(owner, "sync")["doc"]
    assert saved["dbs"][did]["order"] == [a, b] and saved["pages"][a] == row
    commit(editor, state, {a: regroup})
    state = post(owner, "sync")
    assert state["doc"]["pages"][a]["props"]["body"] == "Done"
    commit(owner, state, {a: dict(state["doc"]["pages"][a], locked=True)},
           {did: dict(state["doc"]["dbs"][did], locked=False)})
    state = post(editor, "sync")
    row = state["doc"]["pages"][a]
    reverse = dict(state["doc"]["dbs"][did], order=[b, a])
    commit(editor, state, {a: dict(row, props=dict(row["props"], body="Open"))}, {did: reverse}, status=403)
    commit(editor, state, dbs={did: reverse})
    saved = post(owner, "sync")["doc"]
    assert saved["dbs"][did]["order"] == [b, a] and saved["pages"][a] == row


def test_individual_record_edit_does_not_grant_ordering(server):
    owner, editor, user, host, source, did, a, b = linked_drag_fixture(server)
    post(owner, "grant", page=host, target=user, role=1)
    post(owner, "grant", page=source, target=user, role=2)
    post(owner, "grant", page=a, target=user, role=3)
    state = post(editor, "sync")
    assert state["dbRoles"][did] == 2 and state["roles"][a] == 3
    row = state["doc"]["pages"][a]
    regroup = dict(row, props=dict(row["props"], body="Done"))
    reverse = dict(state["doc"]["dbs"][did], order=[b, a])
    commit(editor, state, {a: regroup}, {did: reverse}, status=403)
    assert post(owner, "sync")["doc"]["pages"][a] == row
    commit(editor, state, {a: regroup})
    saved = post(owner, "sync")["doc"]
    assert saved["dbs"][did]["order"] == [a, b]
    assert saved["pages"][a]["props"]["body"] == "Done"


def _remove_body_delta(state, did):
    doc = state["doc"]
    table = doc["dbs"][did]
    rows = {
        k: dict(p, props={key: value for key, value in p["props"].items() if key != "body"})
        for k, p in doc["pages"].items()
        if p.get("db") == did and "body" in p["props"]
    }
    return dict(pages=rows, dbs={did: dict(table, columns=[c for c in table["columns"] if c["id"] != "body"])})


def test_column_integrity_processed_dependencies_replay_and_undo(server):
    """Check the transaction's final state, including a nested filter on a second page."""
    from copy import deepcopy

    owner, editor, user, host, source, did, a, b = linked_drag_fixture(server)
    state = post(owner, "sync")
    page = state["doc"]["pages"][host]
    view = page["blocks"][0]["views"][0]
    keep = dict(col="title", op="contains", value="公开")
    view["filters"] = [dict(logic="and", filters=[keep, dict(col="body", op="eq", value="Done")])]
    view["sorts"] = [dict(col="body", dir="asc")]
    commit(owner, state, {host: page})
    for pid in (source, host):
        post(owner, "grant", page=pid, target=user, role=4)
    before = post(editor, "sync")
    original = before["doc"]
    delta = _remove_body_delta(before, did)
    updated = deepcopy(original["pages"][host])
    view = updated["blocks"][0]["views"][0]
    view.pop("group")
    view["filters"][0]["filters"] = [keep]
    view["sorts"] = []
    delta["pages"][host] = updated
    request = dict(request=uid(), delta=delta, versions=before["versions"], since=before["rev"], access=before["access"])
    first = post(editor, "commit", **request)
    after = post(editor, "sync")
    assert after["doc"]["pages"][host] == updated
    assert after["doc"]["dbs"][did] == delta["dbs"][did]
    for pid in (a, b):
        assert after["doc"]["pages"][pid] == delta["pages"][pid]
    repeated = post(editor, "commit", **request)
    assert repeated["duplicate"] and repeated["commit"] == first["commit"] == after["rev"]
    # Apply the inverse just like a client undo. Retrying the original request
    # must acknowledge the old write without deleting the restored column.
    pages = {pid: original["pages"][pid] for pid in (a, b, host)}
    commit(editor, after, pages, {did: original["dbs"][did]})
    restored = post(editor, "sync")
    replay = post(editor, "commit", **request)
    assert replay["duplicate"] and replay["commit"] == first["commit"] < restored["rev"]
    assert replay["rev"] == restored["rev"]
    live = post(editor, "sync")["doc"]
    assert live["dbs"][did] == original["dbs"][did]
    for pid, page in pages.items():
        assert live["pages"][pid] == page


def test_column_integrity_readonly_host_rename_and_rejection(server):
    owner, editor, user, host, source, did, a, b = linked_drag_fixture(server)
    post(owner, "grant", page=source, target=user, role=4)
    post(owner, "grant", page=host, target=user, role=1)
    original = post(owner, "sync")
    state = post(editor, "sync")
    assert state["roles"][host] == 1 and state["dbRoles"][did] == 4
    delta = _remove_body_delta(state, did)
    delta["pages"][host] = dict(state["doc"]["pages"][host], blocks=[])
    commit(editor, state, status=403, **delta)
    assert post(owner, "sync")["doc"] == original["doc"]
    table = state["doc"]["dbs"][did]
    renamed = dict(table, columns=[dict(c, name="New name") if c["id"] == "body" else c for c in table["columns"]])
    commit(editor, state, dbs={did: renamed})
    current = post(owner, "sync")
    assert current["doc"]["dbs"][did] == renamed
    for pid in (host, source, a, b):
        assert current["versions"]["pages"][pid] == original["versions"]["pages"][pid]
        assert current["doc"]["pages"][pid] == original["doc"]["pages"][pid]


@pytest.mark.parametrize("share_back", [False, True], ids=["private", "shared-readonly"])
def test_column_integrity_reader_view_cannot_veto_source(server, share_back):
    """A member can keep a personal linked view without editing the source."""
    app, owner, _ = server
    reader = add(app, owner, "personal-reader")
    user = post(reader, "me")["user"]["id"]
    source, did, yes, no = group_db(owner, user)
    post(owner, "grant", page=source, target=user, role=1)
    post(owner, "rules", page=source, db=did, rules=dict(
        person="assignee", onlyAssigned=True, assigned=3, columns={"confidential": {"default": 0}},
    ))
    state = post(reader, "sync")
    assert state["dbRoles"][did] == 1 and no not in state["doc"]["pages"]
    host = make_page("Personal " + uid())
    literal = "Filter " + uid()
    view = dict(id=uid(), name="Personal", layout="table", hidden=[], widths={}, wrap={}, calc={}, sorts=[],
                filters=[dict(logic="and", filters=[dict(col="body", op="eq", value=literal)])])
    host["blocks"] = [make_block("database", db=did, linked=True, views=[view])]
    commit(reader, state, {host["id"]: host})
    if share_back:
        post(reader, "grant", page=host["id"], target=post(owner, "me")["user"]["id"], role=1)
    before = post(owner, "sync")
    if share_back:
        assert before["roles"][host["id"]] == 1
    else:
        assert host["id"] not in before["doc"]["pages"]
    result = commit(owner, before, **_remove_body_delta(before, did))
    after = post(owner, "sync")
    if not share_back:
        for secret in (host["id"], host["title"], view["id"], literal):
            assert secret not in str(result) and secret not in str(after)
    assert all(c["id"] != "body" for c in after["doc"]["dbs"][did]["columns"])
    visible = post(reader, "sync")["doc"]
    assert visible["dbs"][did]["order"] == [yes]
    assert no not in str(visible)
    assert "confidential" not in visible["pages"][yes]["props"]
    assert visible["pages"][host["id"]]["title"] == host["title"]


@pytest.mark.parametrize("case", ["retained-in-pending", "hidden-trash", "hidden-zero", "hidden-cleared"])
def test_column_integrity_cannot_orphan_record_values(server, case):
    """Validate final values, not just the presence of a page in the delta."""
    app, owner, _ = server
    editor = add(app, owner, "column-editor")
    user = post(editor, "me")["user"]["id"]
    source, did, visible, other = group_db(owner, user)
    post(owner, "grant", page=source, target=user, role=4)
    state = post(owner, "sync")
    row = state["doc"]["pages"][other]
    secret = "Value " + uid()
    row.update(title="Record " + uid(), props=dict(row["props"], body=secret))
    pages, tables = {other: row}, {}
    if case.startswith("hidden-"):
        row["trash"] = 123456789
    if case == "hidden-cleared":
        del row["props"]["body"]
    if case == "hidden-zero":
        table = tables[did] = state["doc"]["dbs"][did]
        next(c for c in table["columns"] if c["id"] == "body")["type"] = "number"
        pages[visible] = state["doc"]["pages"][visible]
        pages[visible]["props"]["body"] = 1
        row["props"]["body"] = 0
    commit(owner, state, pages, tables)
    before = post(owner, "sync")
    current = post(editor, "sync")
    delta = _remove_body_delta(current, did)
    if case.startswith("hidden-"):
        assert other not in current["doc"]["pages"] and current["doc"]["dbs"][did]["order"] == [visible]
    else:
        delta["pages"][other] = dict(current["doc"]["pages"][other], title="Unrelated edit")

    cleared = case == "hidden-cleared"
    result = commit(editor, current, status=200 if cleared else 409, **delta)
    if case.startswith("hidden-"):
        for value in (other, row["title"], secret):
            assert value not in str(result)
    after = post(owner, "sync")
    if not cleared:
        assert after["rev"] == before["rev"] and after["doc"] == before["doc"]
    else:
        table = after["doc"]["dbs"][did]
        assert table["order"] == [visible, other] and all(c["id"] != "body" for c in table["columns"])
        assert after["doc"]["pages"][other] == row
        assert "body" not in after["doc"]["pages"][visible]["props"]


def test_column_delete_and_type_change_protect_locked_trashed_and_hidden_records(server):
    """Deleting or altering a source column must not leave residual values on protected/trashed rows."""
    from copy import deepcopy

    app, owner, site = server
    editor = add(app, owner, "schema-editor")
    ed_uid = post(editor, "me")["user"]["id"]
    peer = add(app, owner, "schema-peer")
    peer_uid = post(peer, "me")["user"]["id"]

    source, did, row_a, row_b = group_db(owner, ed_uid)
    post(owner, "grant", page=source, target=ed_uid, role=4)
    post(owner, "grant", page=source, target=peer_uid, role=1)

    # Add a select column, a temporary column, and lock row_b + trash a third record.
    state = post(owner, "sync")
    db = deepcopy(state["doc"]["dbs"][did])
    db["columns"].extend([
        {
            "id": "level",
            "type": "select",
            "name": "密级",
            "width": 140,
            "options": [{"name": "公开", "color": "green"}, {"name": "绝密", "color": "red"}],
        },
        {"id": "temp", "type": "text", "name": "临时", "width": 140, "options": []},
    ])
    pa = deepcopy(state["doc"]["pages"][row_a])
    pa["props"].update(level="公开", temp="临时A")
    pb = deepcopy(state["doc"]["pages"][row_b])
    pb["props"].update(level="绝密")
    pb["locked"] = True
    row_c = make_page("回收站机密记录", source, db=did, num=3, trash=222)
    row_c["props"] = {"assignee": [ed_uid], "confidential": "回收站机密值", "body": "保留", "level": "绝密"}
    db["order"].append(row_c["id"])
    db["seq"] = 3
    commit(owner, state, {row_a: pa, row_b: pb, row_c["id"]: row_c}, {did: db})

    # Third-party pages (invisible with OR filter + visible read-only with AND filter)
    # must NOT block source owner's legitimate column deletion or type change.
    p_hidden = make_page("第三方私密OR页")
    v_or = dict(
        id=uid(),
        name="公开或非空",
        layout="table",
        logic="or",
        widths={},
        wrap={},
        calc={},
        sorts=[],
        hidden=[],
        filters=[{"col": "temp", "op": "eq", "value": "临时A"}, {"col": "level", "op": "eq", "value": "公开"}],
    )
    p_hidden["blocks"] = [make_block("database", db=did, linked=True, views=[v_or])]
    p_ro = make_page("第三方只读筛选页")
    v_ro = dict(
        id=uid(),
        name="只读临时",
        layout="table",
        widths={},
        wrap={},
        calc={},
        sorts=[],
        hidden=[],
        filters=[{"col": "temp", "op": "eq", "value": "临时A"}],
    )
    p_ro["blocks"] = [make_block("database", db=did, linked=True, views=[v_ro])]
    commit(peer, post(peer, "sync"), {p_hidden["id"]: p_hidden, p_ro["id"]: p_ro})
    post(peer, "grant", page=p_ro["id"], target=state["user"]["id"], role=1)

    # 1) Editor cannot delete `confidential` (held by locked row_b and invisible trashed row_c).
    ed_state = post(editor, "sync")
    assert row_c["id"] not in ed_state["doc"]["pages"]
    db_no_conf = deepcopy(ed_state["doc"]["dbs"][did])
    db_no_conf["columns"] = [c for c in db_no_conf["columns"] if c["id"] != "confidential"]
    pa_clean = deepcopy(ed_state["doc"]["pages"][row_a])
    pa_clean["props"].pop("confidential", None)
    denied = commit(editor, ed_state, {row_a: pa_clean}, {did: db_no_conf}, status=409)
    assert row_b not in str(denied) and row_c["id"] not in str(denied)
    assert "回收站机密" not in str(denied) and "保密" not in str(denied)

    # 2) Editor cannot mutate `confidential` to formula/select/date or drop in-use option "绝密".
    for patch_col in (
        {"id": "confidential", "type": "formula", "formula": 'prop("title")'},
        {"id": "confidential", "type": "select", "options": [{"name": "仅A", "color": "blue"}]},
        {"id": "confidential", "type": "date", "options": []},
    ):
        db_mut = deepcopy(ed_state["doc"]["dbs"][did])
        for c in db_mut["columns"]:
            if c["id"] == patch_col["id"]:
                c.update(patch_col)
        reply = commit(editor, ed_state, {row_a: pa_clean}, {did: db_mut}, status=409)
        assert row_b not in str(reply) and row_c["id"] not in str(reply)

    db_drop_opt = deepcopy(ed_state["doc"]["dbs"][did])
    for c in db_drop_opt["columns"]:
        if c["id"] == "level":
            c["options"] = [o for o in c["options"] if o["name"] != "绝密"]
    commit(editor, ed_state, dbs={did: db_drop_opt}, status=409)

    # 3) Column rename succeeds even when protected/trashed records hold values.
    db_ren = deepcopy(ed_state["doc"]["dbs"][did])
    for c in db_ren["columns"]:
        if c["id"] == "confidential":
            c["name"] = "内部备注"
    commit(editor, ed_state, dbs={did: db_ren})

    # 4) Ordinary deletion of `temp` (locked row_b & trashed row_c have no `temp` value;
    #    third-party visible-RO & invisible pages filter on `temp`) MUST succeed and support Undo!
    owner_state = post(owner, "sync")
    assert p_hidden["id"] not in owner_state["doc"]["pages"]
    assert owner_state["roles"][p_ro["id"]] == 1
    db_no_temp = deepcopy(owner_state["doc"]["dbs"][did])
    db_no_temp["columns"] = [c for c in db_no_temp["columns"] if c["id"] != "temp"]
    pa_no_temp = deepcopy(owner_state["doc"]["pages"][row_a])
    pa_no_temp["props"].pop("temp", None)
    commit(owner, owner_state, {row_a: pa_no_temp}, {did: db_no_temp})
    peer_after = post(peer, "sync")["doc"]
    assert peer_after["pages"][p_hidden["id"]]["blocks"][0]["views"][0] == v_or
    assert peer_after["pages"][p_ro["id"]]["blocks"][0]["views"][0] == v_ro

    # Undo deleting `temp` with the original column ID restores original values cleanly.
    owner_after = post(owner, "sync")
    db_undo = deepcopy(owner_after["doc"]["dbs"][did])
    db_undo["columns"].append({"id": "temp", "type": "text", "name": "临时", "width": 140, "options": []})
    pa_undo = deepcopy(owner_after["doc"]["pages"][row_a])
    pa_undo["props"]["temp"] = "临时A"
    commit(owner, owner_after, {row_a: pa_undo}, {did: db_undo})
    assert post(owner, "sync")["doc"]["pages"][row_a]["props"]["temp"] == "临时A"

    # 5) Owner omitting trashed row_c when deleting `confidential` is rejected (409),
    #    while cleaning all records (including locked row_b & trashed row_c) in the same commit succeeds.
    owner_state = post(owner, "sync")
    db_no_conf2 = deepcopy(owner_state["doc"]["dbs"][did])
    db_no_conf2["columns"] = [c for c in db_no_conf2["columns"] if c["id"] != "confidential"]
    pa_c2 = deepcopy(owner_state["doc"]["pages"][row_a])
    pb_c2 = deepcopy(owner_state["doc"]["pages"][row_b])
    pa_c2["props"].pop("confidential", None)
    pb_c2["props"].pop("confidential", None)
    commit(owner, owner_state, {row_a: pa_c2, row_b: pb_c2}, {did: db_no_conf2}, status=409)
    pc_c2 = deepcopy(owner_state["doc"]["pages"][row_c["id"]])
    pc_c2["props"].pop("confidential", None)
    commit(owner, owner_state, {row_a: pa_c2, row_b: pb_c2, row_c["id"]: pc_c2}, {did: db_no_conf2})

    # 6) Pre-existing legacy orphaned prop cannot resurface when adding a column with the same ID.
    with site.db(True) as raw_db:
        body = raw_db.execute("SELECT data FROM pages WHERE id=?", (row_b,)).fetchone()[0]
        import json

        parsed = json.loads(body)
        parsed["props"]["legacy_col"] = "历史遗留残值"
        raw_db.execute("UPDATE pages SET data=? WHERE id=?", (json.dumps(parsed, ensure_ascii=False), row_b))
    owner_state = post(owner, "sync")
    db_re = deepcopy(owner_state["doc"]["dbs"][did])
    db_re["columns"].append({"id": "legacy_col", "type": "text", "name": "复用旧列", "width": 140, "options": []})
    res = commit(owner, owner_state, dbs={did: db_re}, status=409)
    assert "历史遗留残值" not in str(res) and row_b not in str(res)


def _column_fixture(server, typ, value, *, protected=False):
    app, owner, _ = server
    editor = add(app, owner, "schema-editor") if protected else owner
    s = post(owner, "sync")
    source, did = s["doc"]["home"], uid()
    host = s["doc"]["pages"][source]
    view = dict(id=uid(), name="All", layout="table", widths={}, wrap={}, calc={}, sorts=[], hidden=[], filters=[])
    host["blocks"].append(make_block("database", db=did, views=[view]))
    row = make_page("Sample", source, db=did, num=1, locked=protected)
    row["props"]["body"] = value
    cols = [dict(type=t, id=k, width=140, name=k, options=[]) for t, k in (("title", "title"), (typ, "body"))]
    table = dict(id=did, title="Isolated sample", page=source, seq=1, order=[row["id"]], templates=[], columns=cols)
    commit(owner, s, {source: host, row["id"]: row}, {did: table})
    if protected:
        post(owner, "grant", page=source, target=post(editor, "me")["user"]["id"], role=4)
    return owner, editor, did, row["id"]


def _convert_column(snapshot, did, typ, **extra):
    db = snapshot["doc"]["dbs"][did]
    title, c = db["columns"]
    return {did: dict(db, columns=[title, dict(c, type=typ, **extra)])}


@pytest.mark.parametrize("number", [0, 1])
def test_column_contract_convert_number_checkbox_and_undo(server, number):
    owner, _, did, rid = _column_fixture(server, "number", number)
    before = post(owner, "sync")
    old = before["doc"]["pages"][rid]
    row = dict(old, props={"body": bool(number)})
    commit(owner, before, {rid: row}, _convert_column(before, did, "check"))
    changed = post(owner, "sync")
    assert changed["doc"]["pages"][rid]["props"]["body"] is bool(number)
    commit(owner, changed, {rid: old}, {did: before["doc"]["dbs"][did]})
    restored = post(owner, "sync")["doc"]["pages"][rid]["props"]["body"]
    assert type(restored) is int and restored == number


@pytest.mark.parametrize(("kind", "value"), [
    ("select", "Unlisted tag"),
    ("multi", ["Unlisted tag"]),
    ("date", "2028-02-29T10:14:23Z"),
])
def test_column_contract_undo_existing_unregistered_value(server, kind, value):
    owner, _, did, rid = _column_fixture(server, kind, value)
    before = post(owner, "sync")
    original = before["doc"]["pages"][rid]
    text = value[0] if isinstance(value, list) else value
    changed = dict(original, props={"body": text}, updated=original["updated"] + 1)
    commit(owner, before, {rid: changed}, _convert_column(before, did, "text"))
    state = post(owner, "sync")
    commit(owner, state, {rid: original}, {did: before["doc"]["dbs"][did]})
    assert post(owner, "sync")["doc"]["pages"][rid]["props"]["body"] == value


@pytest.mark.parametrize(("kind", "blank"), [
    ("check", False), ("multi", []), ("date", {"start": "", "end": ""}), ("text", ""),
])
def test_column_contract_blank_locked_remove_and_restore(server, kind, blank):
    owner, editor, did, rid = _column_fixture(server, kind, blank, protected=True)
    state = post(editor, "sync")
    old = state["doc"]["dbs"][did]
    assert state["roles"][rid] == 4 and state["doc"]["pages"][rid]["locked"]
    commit(editor, state, dbs={did: dict(old, columns=old["columns"][:1])})
    removed = post(editor, "sync")
    assert "body" not in removed["doc"]["pages"][rid]["props"]
    commit(editor, removed, dbs={did: old})
    restored = post(owner, "sync")["doc"]["pages"][rid]["props"].get("body")
    assert restored is None or (type(restored) is type(blank) and restored == blank)


@pytest.mark.parametrize(("kind", "blank"), [
    ("check", False), ("multi", []), ("date", {"start": "", "end": ""}),
])
def test_column_contract_blank_locked_conversion(server, kind, blank):
    owner, editor, did, rid = _column_fixture(server, kind, blank, protected=True)
    state = post(editor, "sync")
    commit(editor, state, dbs=_convert_column(state, did, "text"))
    current = post(owner, "sync")["doc"]["pages"][rid]
    assert current["locked"] and current["props"].get("body") in (None, "")


def test_column_contract_convert_visible_relation_and_undo(server):
    owner, _, did, rid = _column_fixture(server, "relation", [])
    initial = post(owner, "sync")
    current = initial["doc"]["pages"][rid]
    target = make_page("Peer record", current["parent"], db=did, num=2)
    schema = _convert_column(initial, did, "relation", target=did)
    schema[did].update(order=[rid, target["id"]], seq=2)
    commit(owner, initial, {rid: dict(current, props={"body": [target["id"]]}), target["id"]: target}, schema)
    linked = post(owner, "sync")
    old = linked["doc"]["pages"][rid]
    new = dict(old, props={"body": target["title"]}, updated=old["updated"] + 1)
    changed = _convert_column(linked, did, "text")
    changed[did]["columns"][1].pop("target")
    commit(owner, linked, {rid: new}, changed)
    after = post(owner, "sync")
    assert after["doc"]["pages"][rid]["props"] == {"body": "Peer record"}
    commit(owner, after, {rid: old}, {did: linked["doc"]["dbs"][did]})
    assert post(owner, "sync")["doc"]["pages"][rid]["props"] == {"body": [target["id"]]}


@pytest.mark.parametrize("invalid", ["2026-02-30", "2028-02-29T25:70"])
def test_column_contract_incompatible_date_residue(server, invalid):
    owner, _, did, rid = _column_fixture(server, "text", invalid)
    state = post(owner, "sync")
    payload = dict(action="commit", versions=state["versions"], since=state["rev"], access=state["access"],
                   delta=dict(dbs=_convert_column(state, did, "date")))
    result = owner.post("/api/team", json=payload)
    assert result.status_code == 409
    after = post(owner, "sync")
    assert after["rev"] == state["rev"] and after["doc"]["pages"][rid]["props"]["body"] == invalid


@pytest.mark.parametrize(("kind", "blank", "target"), [
    ("check", False, "text"),
    ("multi", [], "text"),
    ("date", {"start": "", "end": ""}, "text"),
    ("text", "", "check"),
])
def test_column_blank_undo_restores_converted_schema(server, kind, blank, target):
    owner, editor, did, rid = _column_fixture(server, kind, blank, protected=True)
    initial = post(editor, "sync")
    assert initial["roles"][rid] == 4 and initial["doc"]["pages"][rid]["locked"]
    converted = _convert_column(initial, did, target)
    commit(editor, initial, dbs=converted)

    def check_blank(snapshot):
        assert snapshot["doc"]["dbs"][did]["columns"] == converted[did]["columns"]
        page = snapshot["doc"]["pages"][rid]
        value = page["props"].get("body")
        assert page["locked"] and (value is None or (value is False if target == "check" else value == ""))

    before_delete = post(editor, "sync")
    check_blank(before_delete)
    saved = before_delete["doc"]["dbs"][did]
    commit(editor, before_delete, dbs={did: dict(saved, columns=saved["columns"][:1])})
    deleted = post(editor, "sync")
    assert [col["id"] for col in deleted["doc"]["dbs"][did]["columns"]] == ["title"]
    assert "body" not in deleted["doc"]["pages"][rid]["props"]
    commit(editor, deleted, dbs={did: saved})
    check_blank(post(editor, "sync"))
    check_blank(post(owner, "sync"))


def test_column_blank_rejects_unseen_replacement_type(server):
    owner, editor, did, rid = _column_fixture(server, "check", False, protected=True)
    original = post(editor, "sync")
    db = original["doc"]["dbs"][did]
    assert original["doc"]["pages"][rid]["props"]["body"] is False
    commit(editor, original, dbs={did: dict(db, columns=db["columns"][:1])})
    deleted = post(editor, "sync")
    conflict = commit(editor, deleted, dbs=_convert_column(original, did, "text"), status=409)
    assert rid not in str(conflict)
    after = post(owner, "sync")
    assert after["rev"] == deleted["rev"]
    assert after["doc"]["dbs"][did]["columns"] == db["columns"][:1]
    assert "body" not in after["doc"]["pages"][rid]["props"]


@pytest.mark.parametrize("edit", ["title", "value"])
def test_column_zero_false_stale_record_merge(server, edit):
    owner, _, did, rid = _column_fixture(server, "number", 0)
    editor = add(server[0], owner, "column-merge-editor")
    source = post(owner, "sync")["doc"]["dbs"][did]["page"]
    post(owner, "grant", page=source, target=post(editor, "me")["user"]["id"], role=4)
    old = post(editor, "sync")
    stale = old["doc"]["pages"][rid]
    number = stale["props"]["body"]
    assert type(number) is int and number == 0
    initial = post(owner, "sync")
    row = dict(initial["doc"]["pages"][rid], props={"body": False})
    commit(owner, initial, {rid: row}, _convert_column(initial, did, "check"))
    converted = post(owner, "sync")
    assert converted["doc"]["pages"][rid]["props"]["body"] is False
    if edit == "title":
        commit(editor, old, {rid: dict(stale, title="Renamed")})
    else:
        commit(editor, old, {rid: dict(stale, props={"body": 1})}, status=409)
    after = post(owner, "sync")
    current = after["doc"]["pages"][rid]
    assert current["props"]["body"] is False
    assert current["title"] == ("Renamed" if edit == "title" else stale["title"])
    assert after["doc"]["dbs"][did]["columns"][1]["type"] == "check"
    if edit == "value":
        assert after["rev"] == converted["rev"]


def _link_record(owner, did, rid, tid, target):
    state = post(owner, "sync")
    linked = dict(state["doc"]["pages"][rid], props={"body": [target]})
    commit(owner, state, {rid: linked}, _convert_column(state, did, "relation", target=tid))
    after = post(owner, "sync")
    assert after["doc"]["pages"][rid]["props"] == {"body": [target]}
    return after


@pytest.mark.parametrize(("kind", "value"), [("number", 42), ("text", None)])
def test_relation_contract_undo_scalar(server, kind, value):
    owner, _, did, rid = _column_fixture(server, "relation", [])
    linked = _link_record(owner, did, rid, did, rid)
    old = linked["doc"]["pages"][rid]
    new = dict(old, props={"body": value}, updated=old["updated"] + 1)
    changed = _convert_column(linked, did, kind)
    changed[did]["columns"][1].pop("target")
    commit(owner, linked, {rid: new}, changed)
    after = post(owner, "sync")
    assert after["doc"]["pages"][rid]["props"].get("body") == value
    commit(owner, after, {rid: old}, {did: linked["doc"]["dbs"][did]})
    assert post(owner, "sync")["doc"]["pages"][rid]["props"] == {"body": [rid]}


def test_relation_contract_null_text_to_relation(server):
    owner, _, did, rid = _column_fixture(server, "text", None)
    state = post(owner, "sync")
    commit(owner, state, dbs=_convert_column(state, did, "relation", target=did))
    after = post(owner, "sync")
    row = after["doc"]["pages"][rid]
    assert row["props"].get("body", []) == []
    commit(owner, after, {rid: dict(row, props={"body": [rid]})})
    assert post(owner, "sync")["doc"]["pages"][rid]["props"] == {"body": [rid]}


def _link_private_record(server, did, rid):
    app, owner, site = server
    peer = add(app, owner, "target-owner")
    _, _, tid, target = _column_fixture((app, peer, site), "text", "Private target")
    pid = post(peer, "sync")["doc"]["dbs"][tid]["page"]
    user = post(owner, "me")["user"]["id"]
    post(peer, "grant", page=pid, target=user, role=1)
    _link_record(owner, did, rid, tid, target)
    return peer, pid, user, tid, target


@pytest.mark.parametrize("existing", ["empty", "missing", "hidden"])
def test_relation_contract_reject_non_arrays(server, existing):
    owner, _, did, rid = _column_fixture(server, "relation", [])
    if existing == "missing":
        state = post(owner, "sync")
        commit(owner, state, {rid: dict(state["doc"]["pages"][rid], props={})})
    elif existing == "hidden":
        peer, pid, user, _, _ = _link_private_record(server, did, rid)
        post(peer, "grant", page=pid, target=user, role=0)
    before = post(owner, "sync")
    row = before["doc"]["pages"][rid]
    assert row["props"] == ({} if existing == "missing" else {"body": []})
    for invalid in (42, "record", False, "", {}, None):
        commit(owner, before, {rid: dict(row, props={"body": invalid})}, status=422)
    after = post(owner, "sync")
    assert after["rev"] == before["rev"] and after["doc"]["pages"][rid] == row


@pytest.mark.parametrize("hidden", ["locked", "trash", "purged"])
@pytest.mark.parametrize("change", ["remove", "text"])
def test_relation_contract_hidden_target(server, hidden, change):
    owner, _, did, rid = _column_fixture(server, "relation", [])
    peer, pid, user, tid, target = _link_private_record(server, did, rid)
    other = post(peer, "sync")
    original = other["doc"]["pages"][target]
    if hidden == "locked":
        commit(peer, other, {target: dict(original, locked=True)})
        post(peer, "grant", page=pid, target=user, role=0)
    else:
        commit(peer, other, {target: dict(original, trash=123)})
        if hidden == "purged":
            trashed = post(peer, "sync")
            commit(peer, trashed, {target: None}, {tid: dict(trashed["doc"]["dbs"][tid], order=[])})
            assert target not in post(peer, "sync")["doc"]["pages"]

    before = post(owner, "sync")
    row, db = before["doc"]["pages"][rid], before["doc"]["dbs"][did]
    assert target not in before["doc"]["pages"] and row["props"].get("body", []) == []
    if change == "remove":
        schema, props = {did: dict(db, columns=db["columns"][:1])}, {}
    else:
        schema, props = _convert_column(before, did, "text"), {"body": "Replacement"}
        schema[did]["columns"][1].pop("target", None)
    updated = dict(row, props=props, updated=row["updated"] + 1)
    result = commit(owner, before, {rid: updated}, schema, status=200 if hidden == "purged" else 409)
    after = post(owner, "sync")
    if hidden == "purged":
        assert after["doc"]["dbs"][did]["columns"] == schema[did]["columns"]
        assert after["doc"]["pages"][rid]["props"] == props
        return
    assert target not in str(result) and "Private target" not in str(result)
    assert after["rev"] == before["rev"] and after["doc"]["dbs"][did] == db
    if hidden == "locked":
        post(peer, "grant", page=pid, target=user, role=1)
    else:
        commit(peer, post(peer, "sync"), {target: original})
    assert post(owner, "sync")["doc"]["pages"][rid]["props"] == {"body": [target]}


def test_dynamic_collections_visible_versioned_and_private(server):
    app, owner, _ = server
    peer = add(app, owner, "collection-peer")
    member = post(peer, "sync")["user"]["id"]
    pid = post(owner, "sync")["doc"]["home"]
    tabs = [dict(id="home", name="主页", shortcuts=["library"], sections=[], options={})]
    rule = dict(id="reports", name="近两周的附件", scope="tree", parent=pid, days=14,
                term="报告", files="with", favorite=False)
    ordinary = dict(rule, id="other", name="收藏", scope="all", parent="", favorite=True)
    post(peer, "sidebar-save", 403, version=0, tabs=tabs, collections=[rule])
    post(owner, "grant", page=pid, target=member, role=1)
    for bad in (None, {}, [rule, rule], [dict(rule, days=True)], [dict(rule, scope="all")],
                [dict(rule, scope="foreign")], [dict(rule, days=15)], [dict(rule, parent="")],
                [dict(rule, files="bad")], [dict(rule, name=" ")], [dict(rule, name="a"*49)],
                [dict(rule, term="b"*129)], [dict(rule, favorite=1)],
                [dict(rule, id=str(i)) for i in range(33)]):
        post(peer, "sidebar-save", 422, version=0, tabs=tabs, collections=bad)
    before = post(peer, "sync")
    saved = post(peer, "sidebar-save", version=0, tabs=tabs, collections=[rule, ordinary])
    assert saved["collections"] == [rule, ordinary]
    assert post(owner, "sync")["sidebar"] is None
    assert post(peer, "sync")["sidebar"] == saved
    assert post(peer, "sync")["rev"] == before["rev"]
    latest = post(peer, "sidebar-save", version=1, tabs=tabs)
    assert latest == dict(saved, version=2)
    post(owner, "grant", page=pid, target=member, role=0)
    redacted = dict(latest, collections=[ordinary])
    assert post(peer, "sync")["sidebar"] == redacted
    conflict = post(peer, "sidebar-save", 409, version=1, tabs=tabs, collections=[])
    assert conflict["sidebar"] == redacted
    assert post(peer, "sidebar-save", version=2, tabs=tabs, collections=[])["collections"] == []
