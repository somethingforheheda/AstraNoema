"""Additional public contract tests shared by ASGI and the Rust wire adapter."""

import base64
import copy

import pytest
from conftest import ORIGIN, add, commit, post, request
from test_oauth import approve, authorize, exchange, refresh, register
from test_remote_mcp import Remote

import notebook_api as api
RIGHTS = ("read", "search", "create", "update", "delete", "upload")
UPLOAD = {
    "name": "upload_attachment",
    "description": "Upload up to 8 MiB as base64 for an authorized page. Use the returned asset_id in attach_asset to add it to the page. No filesystem access.",
    "inputSchema": {
        "type": "object",
        "additionalProperties": False,
        "required": ["page_id", "base64", "mime"],
        "properties": {
            "page_id": api.IDENT,
            "base64": {"type": "string"},
            "mime": {"type": "string", "maxLength": 120},
        },
    },
    "annotations": {"readOnlyHint": False, "destructiveHint": False, "openWorldHint": False},
}


def test_tools_round_trip(server):
    app, browser, _ = server
    remote = Remote(app, browser, {"rights": list(RIGHTS), "all": True})
    definitions = remote.request("tools/list")["result"]["tools"]
    expected = [*api.tools(), UPLOAD]
    assert {t["name"]: t for t in definitions} == {t["name"]: t for t in expected}
    seen = set()

    def use(tool, **args):
        seen.add(tool)
        schema = next(t["inputSchema"] for t in definitions if t["name"] == tool)
        if "if_revision" in schema["properties"]:
            args["if_revision"] = post(browser, "sync")["rev"]
        result = remote.tool(tool, **args)
        assert not result.get("pending"), tool
        return result

    assert use("workspace_info")["page_count"] == 1
    pid = use("create_page", title="演示 🌻", markdown="First\n\nSecond")["id"]
    use("update_page", page_id=pid, title="API example")
    assert use("list_pages")["total"] == 2
    assert use("search_notes", query="api example")["total"] == 1
    use("append_markdown", page_id=pid, markdown="Third")
    old = post(browser, "sync")
    page = old["doc"]["pages"][pid]
    ids = [b["id"] for b in page["blocks"]]
    assert len(ids) >= 3
    use("edit_block", page_id=pid, block_id=ids[0], text="Revised")
    use("replace_text", page_id=pid, block_id=ids[0], old="Revised", new="Changed")
    use("reorder_blocks", page_id=pid, block_ids=list(reversed(ids)))
    assert "Changed" in str(use("get_page", page_id=pid))
    use("remove_block", page_id=pid, block_id=ids[0])
    assert "Changed" not in str(use("get_page", page_id=pid))

    state = post(browser, "sync")
    page = state["doc"]["pages"][pid]
    block = api.make_block("table", widths=[140, 140], cells=[["Name", "Value"], ["A", "B"]])
    page["blocks"].append(block)
    commit(browser, state, {pid: page})
    use("update_table", page_id=pid, block_id=block["id"], cells=[{"row": 1, "column": 1, "text": "示例"}])
    assert "示例" in str(post(browser, "sync")["doc"]["pages"][pid])
    asset = use(
        "upload_attachment", page_id=pid, base64=base64.b64encode(b"disposable").decode(), mime="text/plain"
    )
    use("attach_asset", page_id=pid, asset_id=asset["asset_id"], filename="example.txt")
    assert browser.get("/api/assets/" + asset["asset_id"]).content == b"disposable"

    db = use("create_database", page_id=pid, title="工单", title_column="名称")
    did = db["database_id"]
    use("add_property", database_id=did, column={"name": "数量", "type": "number"})
    view = use("create_view", database_id=did, name="临时", layout="table")
    use("update_view", database_id=did, view_id=view["view_id"], name="永久")
    assert "永久" in str(use("list_databases", include_settings=True))
    row = use("create_record", database_id=did, title="任务", properties={"数量": 12})["id"]
    use("update_record", page_id=row, title="已更新", properties={"数量": 8})
    assert use("query_database", database_id=did, where={"数量": 8})["total"] == 1
    use(
        "batch",
        operations=[
            {"tool": "create_page", "arguments": {"title": "批量测试甲"}},
            {"tool": "create_page", "arguments": {"title": "批量测试乙"}},
        ],
    )
    assert use("search_notes", query="批量测试")["total"] == 2
    spare = use("create_page", title="Trash me")["id"]
    use("trash_page", page_id=spare)
    assert post(browser, "sync")["doc"]["pages"][spare]["trash"]
    use("restore_page", page_id=spare)
    assert not post(browser, "sync")["doc"]["pages"][spare].get("trash")
    use("format_page", page_id=pid, full=True, columns=[])
    use("set_widget", page_id=pid, kind="clock", tone="cream")
    use("link_database", page_id=pid, database_id=did, name="关联", layout="gallery", presentation=True)
    assert seen == remote.names() and len(seen) == len(api.tools()) + 1


def test_real_websocket_blocks_only_conflicting_changes(server):
    app, owner, _ = server
    pid = post(owner, "sync")["doc"]["home"]
    peer = add(app, owner, "tester")
    actor = post(peer, "me")["user"]["id"]
    post(owner, "grant", page=pid, target=actor, role=4)
    remote = Remote(app, owner, {"rights": ["read", "update"], "pages": [pid]})
    state = post(owner, "sync")
    old = state["doc"]["pages"][pid]
    bid = old["blocks"][0]["id"]
    with peer.websocket_connect("/live", headers={"origin": ORIGIN}) as ws:
        ws.send_json({"page": pid, "user": actor, "block": bid})
        assert any(p.get("block") == bid for p in ws.receive_json()["presence"])
        args = {"page_id": pid, "block_id": bid, "text": "冲突", "if_revision": state["rev"]}
        assert remote.tool("edit_block", failed=True, **args)["status"] == 409
        page = copy.deepcopy(old)
        page["blocks"][0]["html"] = "The same block"
        post(owner, "commit", 409, aiWrite=True, versions=state["versions"], delta={"pages": {pid: page}})
        page = copy.deepcopy(old)
        page["blocks"][1]["html"] = "Independent block"
        post(owner, "commit", aiWrite=True, versions=state["versions"], delta={"pages": {pid: page}})
        new = post(owner, "sync")
        assert new["doc"]["pages"][pid]["blocks"][1]["html"] == "Independent block"
        ws.send_json({"page": pid, "user": actor, "block": old["blocks"][1]["id"]})
        for _ in range(10):
            if "presence" in ws.receive_json():
                break
        args["if_revision"] = new["rev"]
        ok = remote.tool("edit_block", **args)
        assert "activityId" in ok and not ok.get("pending")
        assert post(owner, "sync")["doc"]["pages"][pid]["blocks"][0]["html"] == "冲突"


def test_expiry_and_revocation_on_disk(server):
    app, browser, site = server
    client = register(browser)
    code = approve(browser, authorize(browser, client))["code"][0]
    with site.db(True) as db:
        db.execute("UPDATE oauth_codes SET expires=1")
    exchange(browser, client, code, status=400)
    remote = Remote(app, browser, {"rights": ["read"], "all": True}, client)
    approve(browser, authorize(browser, client))
    with site.db(True) as db:
        db.execute("UPDATE oauth_tokens SET expires=1")
        db.execute("UPDATE oauth_codes SET expires=1")
    authorize(browser, client)
    with site.db() as db:
        assert db.execute("SELECT count(*) FROM mcp_grants WHERE token_hash IS NULL").fetchone()[0] == 1
    remote.request("tools/list", status=401)
    new = refresh(browser, client, remote.refresh)
    remote.token = new["access_token"]
    assert remote.names()
    for _ in range(2):
        assert (
            browser.post(
                "/oauth/revoke", data={"client_id": client, "token": new["refresh_token"]}
            ).status_code
            == 200
        )
    remote.request("tools/list", status=401)
    refresh(browser, client, new["refresh_token"], status=400)
    second = Remote(app, browser, {"rights": ["read"], "all": True}, client)
    with site.db(True) as db:
        db.execute("UPDATE oauth_tokens SET deadline=1")
    refresh(browser, client, second.refresh, status=400)
    authorize(browser, client)
    with site.db() as db:
        assert not db.execute("SELECT 1 FROM mcp_grants WHERE token_hash IS NULL").fetchone()


@pytest.mark.parametrize("linked", [False, True])
def test_tree_references_survive_commit_and_undo(server, linked):
    app, owner, _ = server
    state = post(owner, "sync")
    doc = state["doc"]
    pid = doc["home"]
    root = doc["pages"][pid]
    other = api.make_page("other")
    child = api.make_page("child", pid)
    doc["pages"].update({p["id"]: p for p in (other, child)})
    toggle = api.make_block("toggle", "parent", closed=True)
    root["blocks"] = [
        toggle,
        api.make_block("toggle", "inner", depth=1),
        api.make_block("page", page=child["id"], depth=2),
    ]
    created = api.write_note(doc, "create_database", {"title": "table", "page_id": pid}, None)
    source = root["blocks"][-1]
    source["depth"] = 1
    did = created["database_id"]
    row = api.write_note(doc, "create_record", {"database_id": did, "title": "row"}, None)
    root["blocks"].append(api.make_block("text", "end"))
    if linked:
        other["blocks"] = [
            api.make_block("table", widths=[140], cells=[['<a data-ref="' + child["id"] + '">link</a>']]),
            dict(source, linked=True, id=api.new_id()),
        ]
    commit(owner, state, doc["pages"], doc["dbs"])
    remote = Remote(app, owner, {"rights": list(RIGHTS), "all": True})
    effect = remote.tool(
        "remove_block", page_id=pid, block_id=toggle["id"], if_revision=post(owner, "sync")["rev"]
    )
    key = effect["activityId"]
    assert not effect.get("pending")
    updated = post(owner, "sync")["doc"]
    assert updated["pages"][pid]["blocks"] == [root["blocks"][-1]]
    assert (updated["pages"][child["id"]].get("parent") is None) == linked
    for item in (updated["pages"][child["id"]], updated["dbs"][did], updated["pages"][row["id"]]):
        assert bool(item.get("trash")) != linked
    post(owner, "mcp-review", id=key, decision="undo")
    restored = post(owner, "sync")["doc"]
    assert restored["pages"][pid]["blocks"] == root["blocks"]
    assert restored["pages"][child["id"]]["parent"] == pid
    assert not restored["dbs"][did].get("trash")


@pytest.mark.parametrize("mode,workers,model,calls", [
    ("chat", 1, "quill", 3), ("agent", 3, "quill", 5), ("agent", 2, "gpt-6.3-astra", 5),
])
def test_interactive_subagents_share_the_account_and_do_not_edit(models, mode, workers, model, calls):
    _, client, _, _ = models
    before = post(client, "sync")
    scope = {} if mode == "chat" else dict(pages=[before["doc"]["home"]], wholePage=before["doc"]["home"])
    packets = request(
        client, "generate", mode=mode, model=model, prompt=f"新建 {workers} 个子代理评估项目风险，再汇总。",
        approval="review", agentStream=True, remember=True, **scope,
    )
    assert "finished" in packets[-1], packets[-1]
    finished = packets[-1]["finished"]
    assert [p["text"] for p in packets if "text" in p] == [f"已汇总 {workers} 份独立报告。"]
    assert not finished["plan"] and post(client, "sync")["rev"] == before["rev"]
    assert request(client, "settings")["usage"] == calls
    saved = request(client, "chat", id=finished["chat"])["messages"][-1]
    completed = [e for e in saved["activity"] if e["kind"] == "subagent" and e["status"] == "completed"]
    assert sorted(step["index"] for step in completed) == list(range(1, workers + 1))
    assert "独立报告 ·" not in str(saved)


def test_private_worker_sends_only_the_current_bots_skills_and_durable_memory(models):
    from test_ai import model_requests

    _, client, site, _ = models
    request(client, "prefs", defaults={"botRooms": True})
    bot = "bot-writer"
    skills = request(client, "skill", name="落款", workspace=True, prompt="落款写上彩云")["skills"]
    skill = next(s["id"] for s in skills if s.get("workspace"))
    request(client, "room-profile-save", bot=bot, skills=[skill], expected=0)
    form = dict(members=[bot, "bot-analyst"], name="编剧讨论")
    room = request(client, "room-save", **form)
    request(client, "room-post", id=room["id"], expected=room["edited"], prompt="@编辑 记住：项目代号为暖阳",
            target=bot, nonce="worker-memory-01")
    result = request(client, "generate", mode="room", room=room["id"], post="worker-memory-01")
    assert result[-1]["finished"]["remembered"] == ["编辑"]
    request(client, "room-delete", id=room["id"], expected=result[-1]["finished"]["edited"])
    group = request(client, "room-save", **form)
    stored = request(client, "generate", mode="room", room=group["id"], expected=group["edited"],
                     prompt="请检查这句话。", target=bot)[-1]["finished"]
    request(client, "generate", mode="room", room=group["id"], expected=stored["edited"],
            prompt="给个建议", target="bot-analyst")
    calls = [body.decode() for body in model_requests(site)]
    assert len(calls) == 3 and request(client, "settings")["usage"] == 3
    assert "项目代号为暖阳" in calls[1] and "落款写上彩云" in calls[1]
    assert "项目代号为暖阳" not in calls[2] and "落款写上彩云" not in calls[2]
    assert not request(client, "settings")["chats"]


def test_private_worker_addresses_only_mentioned_bots_without_a_summary(models):
    _, client, _, _ = models
    before = post(client, "sync")
    request(client, "prefs", defaults={"botRooms": True})
    group = request(client, "room-save", name="审稿组", members=["bot-analyst", "bot-writer", "bot-reviewer"])
    first = request(client, "generate", mode="room", room=group["id"], expected=group["edited"],
                    prompt="讨论试行计划，@编辑 @策划 各说一句")[-1]
    assert "finished" in first, first
    result = first["finished"]
    assert result["calls"] == 2
    assert [m.get("bot") for m in result["messages"]] == [None, "bot-writer", "bot-analyst"]
    assert all("turn" not in m and "summary" not in m for m in result["messages"])
    saved = request(client, "room-get", id=group["id"])
    assert saved["messages"] == result["messages"]
    assert request(client, "settings")["usage"] == 2 and post(client, "sync")["rev"] == before["rev"]


def test_shared_room_membership_with_separate_worker(models):
    app, owner, _, _ = models
    peer = add(app, owner, "participant")
    for c in (owner, peer):
        request(c, "prefs", defaults={"botRooms": True})
    user = post(peer, "me")["user"]["id"]
    form = dict(name="产品讨论", members=["bot-analyst", "bot-reviewer"], leader="bot-reviewer")
    key = request(owner, "room-save", **form, humans=[user])["id"]
    request(peer, "room-get", 404, id=key)
    request(peer, "room-join", id=key)
    view = request(peer, "room-get", id=key)
    human = request(peer, "room-post", id=key, expected=view["edited"], prompt="请复核")
    assert human["messages"][0]["user"] == user
    assert request(owner, "room-get", id=key, since=view["edited"])["messages"] == human["messages"]
    request(peer, "provider", name="Peer", base="https://provider.example/v1", secret="demo-research",
            models=["quill"], defaults={"agent": {"model": "quill"}})
    reply = request(peer, "generate", mode="room", room=key, expected=human["edited"],
                    prompt="@审阅 检查上面的讨论")[-1]["finished"]
    assert reply["calls"] == 1 and reply["messages"][-1]["bot"] == "bot-reviewer"
    assert request(owner, "settings")["usage"] == 0 and request(peer, "settings")["usage"] == 1
    # An updated tab can quote a legacy batch, post without waiting for the
    # speaker, lose an acknowledgement, and then reconcile both deliveries.
    line = dict(id=key, expected=reply["edited"], prompt="再给出一个例子", nonce="peer-turn-1",
                target="bot-analyst", quote=reply["messages"][-1]["key"])
    saved = request(peer, "room-post", **line)
    assert request(peer, "room-post", **line)["messages"] == saved["messages"]
    assert saved["messages"][0]["quote"]["text"] == reply["messages"][-1]["text"]
    seen = request(owner, "room-get", id=key, since=reply["edited"], live=True, listen=True)
    assert seen["messages"] == saved["messages"]
    response = dict(mode="room", room=key, post=line["nonce"], attempt=1)
    updates = request(peer, "generate", **response)
    assert updates[-1]["finished"]["calls"] == 1
    posted = next(p["activity"]["saved"] for p in updates if p.get("activity", {}).get("phase") == "posted")
    assert posted["messages"][0]["source"] == saved["messages"][0]["key"]
    assert request(owner, "room-get", id=key, since=saved["edited"])["messages"] == posted["messages"]
    request(peer, "generate", 409, **response)
    assert request(peer, "settings")["usage"] == 2
    request(owner, "room-save", id=key, **form, expected=posted["edited"], humans=[])
    request(peer, "room-get", 404, id=key, since=reply["edited"])
    assert request(peer, "room-list")["rooms"] == []


def test_worker_sees_live_edits_and_notifies_on_commit(models):
    app, browser, _, _ = models
    pid = post(browser, "sync")["doc"]["home"]
    peer = add(app, browser, "peer")
    uid = post(peer, "me")["user"]["id"]
    post(browser, "grant", page=pid, target=uid, role=4)
    state = post(browser, "sync")
    before = state["doc"]["pages"][pid]
    result = request(browser, "generate", mode="agent", pages=[pid], prompt="给这个页面改名")
    plan = result[-1]["finished"]["plan"]
    assert plan["operations"][0]["tool"] == "update_page"
    with peer.websocket_connect("/live", headers={"origin": ORIGIN}) as ws:
        ws.send_json({"page": pid, "user": uid, "block": "_title"})
        assert any(p.get("block") == "_title" for p in ws.receive_json()["presence"])
        assert "协作者" in request(browser, "approve", 409, id=plan["id"], shared=True)["error"]
        assert post(peer, "sync")["doc"]["pages"][pid]["title"] == before["title"]
        ws.send_json({"page": pid, "user": uid, "block": before["blocks"][0]["id"]})
        assert any(p.get("block") == before["blocks"][0]["id"] for p in ws.receive_json()["presence"])
        request(browser, "approve", id=plan["id"], shared=True)
        assert "sync" in ws.receive_json()["events"]
        assert post(peer, "sync")["doc"]["pages"][pid]["title"] == "更新后的计划"


def test_shared_live_keeps_channels_independent_and_revalidates_access(server):
    app, owner, _ = server
    state = post(owner, "sync")
    first = state["doc"]["home"]
    second = api.make_page(title="Hidden on the wire", markdown="A separate draft")
    commit(owner, state, {second["id"]: second})
    peer = add(app, owner, "two_tabs")
    user = post(peer, "me")["user"]["id"]
    for page in [first, second["id"]]:
        post(owner, "grant", page=page, target=user, role=4)
    snap = post(owner, "sync")
    a, b = snap["doc"]["pages"][first]["blocks"][:2]
    assert peer.get("/mode.json").json()["sharedLive"] == 1

    with peer.websocket_connect("/live", headers={"origin": ORIGIN}) as stream:
        stream.send_json({"pool": 1, "user": user, "workspace": ""})
        assert stream.receive_json() == {"pool": 1}

        def position(channel, page, block):
            stream.send_json({"user": user, "channel": channel, "page": page, "block": block, "start": 2, "end": 4})

        def wait_for(expected):
            for _ in range(12):
                packet = stream.receive_json()
                assert "Hidden on the wire" not in str(packet) and "A separate draft" not in str(packet)
                if packet.get("channels") == expected:
                    return packet["peers"]
            pytest.fail("missing pooled presence")

        position("one", first, a["id"])
        position("two", first, b["id"])
        position("three", second["id"], second["blocks"][0]["id"])
        positions = wait_for({"one": first, "two": first, "three": second["id"]})
        assert {p["block"] for p in positions[first]} == {a["id"], b["id"]}
        assert all(p["start"] == 2 and p["end"] == 4 and "row" not in p for p in positions[first])
        assert len(positions[second["id"]]) == 1
        # A tab cannot accidentally retire its sibling's conflict guard.
        for offset in (0, 1):
            page = copy.deepcopy(snap["doc"]["pages"][first])
            page["blocks"][offset]["html"] = "Another writer"
            post(owner, "commit", 409, aiWrite=True, versions=snap["versions"], delta={"pages": {first: page}})
        stream.send_json({"user": user, "channel": "one", "leave": True})
        positions = wait_for({"two": first, "three": second["id"]})
        assert [p["block"] for p in positions[first]] == [b["id"]]
        allowed = copy.deepcopy(snap["doc"]["pages"][first])
        allowed["blocks"][0]["html"] = "Released"
        post(owner, "commit", aiWrite=True, versions=snap["versions"], delta={"pages": {first: allowed}})
        assert "sync" in stream.receive_json()["events"]
        post(owner, "grant", page=second["id"], target=user, role=0)
        assert second["id"] not in post(peer, "sync")["doc"]["pages"]
        position("two", first, b["id"])
        positions = wait_for({"two": first})
        assert second["id"] not in positions
        assert positions[first][0]["block"] == b["id"]
