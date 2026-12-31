"""Optional workspace room contracts through the Rust supervisor and AI worker."""

import asyncio
import json
from threading import Event

import httpcore
import pytest
from conftest import add, post, request
from test_agent_graph import Script

from team import room_routing as route
from team.core import Problem


def enable(client, on=True):
    return request(client, "prefs", defaults={"botRooms": on})


def create(client, *members):
    enable(client)
    ids = list(members) or ["bot-analyst", "bot-reviewer"]
    return request(client, "room-save", name="周会讨论", members=ids, leader=ids[0])


def run(client, room, prompt="大家怎么看？", status=200, **extra):
    return request(client, "generate", status, mode="room", room=room["id"],
                   expected=room["edited"], prompt=prompt, **extra)


def read(client, room):
    return request(client, "room-get", id=room["id"])


@pytest.mark.parametrize("choice, confidence, result", [
    ("edit", 0.6, (["edit"], "member")),
    ("__everyone__", 0.93, (["data", "edit"], "everyone")),
    ("edit", 0.59, (["data"], "fallback")),
    ("outside", 0.99, (["data"], "fallback")),
    ("edit", True, (["data"], "fallback")),
    ("edit", 1.01, (["data"], "fallback")),
    ("edit", float("nan"), (["data"], "fallback")),
])
def test_room_route_requires_a_confident_active_member(choice, confidence, result):
    assert route.decide(json.dumps({"choice": choice, "pTop": confidence}), ["data", "edit"], "data") == result


def test_room_context_and_mentions():
    members = [dict(id="data", name="数据", description="计算"), dict(id="edit", name="编辑", description="校对")]
    recent = [{"name": "我", "text": "X" * 600} for _ in range(15)]
    view = route.routing_request("会议", members, recent, "新问题", "甲", ["甲", "乙"])
    assert len(view["state"]["recent_messages"]) == 11
    assert len(view["state"]["recent_messages"][0]["text"]) == 500
    assert route.mentions("＠编辑， @数据 @编辑 检查", members) == ["edit", "data"]
    assert route.mentions("@所有人 核对", members) == ["data", "edit"]
    assert route.mentions("引用的 @编辑 不点名", members) == []
    with pytest.raises(Problem):
        route.mentions("@编辑部 看一下", members)
    assert route.decide("invalid", ["data", "edit"], "edit") == (["edit"], "fallback")
    assert list(route.round_passes(["data", "edit"], 2)) == [(1, "data"), (1, "edit"), (2, "data"), (2, "edit")]


def test_only_highlight_a_complete_sequence_of_requested_rounds():
    assert route.turn_request("三轮。第一轮提出，第二轮检验，第三轮定稿。", 2, 3) == "检验"
    assert route.turn_request("Round 1: Check. Round 2: Sum.", 1, 2) == "Check"
    assert route.turn_request("第1轮：列出想法。第2轮：最终意见", 2, 2) == "最终意见"
    for ambiguous in ("上一年的第一轮活动，第二轮活动", "第一轮提问", "第二轮说话，第一轮回顾"):
        assert not route.turn_request(ambiguous, 1, 2)


def test_rooms_opt_in_owner_scoped_and_not_private_chat_history(models):
    app, client, site, _ = models
    assert "rooms" not in request(client, "settings")
    request(client, "room-save", 403, name="群")
    request(client, "prefs", 422, defaults={"botRooms": 1})
    room = create(client)
    config = request(client, "settings")
    assert config["chats"] == [] and [r["id"] for r in config["rooms"]] == [room["id"]]
    request(client, "chat", 422, id=room["id"])
    request(client, "delete-chat", 422, id=room["id"])
    request(client, "generate", 422, chat=room["id"], mode="chat", prompt="续聊")
    peer = add(app, client, "coworker")
    assert not enable(peer)["rooms"]
    for action in ["room-get", "room-delete"]:
        request(peer, action, 404, id=room["id"], expected=room["edited"])
    run(peer, room, status=404)
    assert "rooms" not in enable(client, False)
    run(client, room, status=403)
    request(client, "room-get", 403, id=room["id"])
    assert len(enable(client)["rooms"]) == 1 and not read(client, room)["messages"]
    request(client, "room-delete", id=room["id"], expected=room["edited"])
    assert not request(client, "settings")["rooms"] and not site.mock.calls


def test_room_member_mentions_and_multiple_passes_are_independent_of_dm(models):
    _, client, site, _ = models
    before = post(client, "sync")
    room = create(client)
    site.mock = mock = Script("私人对话密文", "第一条 @所有人", "第二条", "第三条", "第四条", "结论")
    request(client, "generate", mode="chat", prompt="私聊内容", remember=True)
    packets = run(client, room, "@全员 分析周会改动", turns=2, summarize=True)
    assert "finished" in packets[-1], packets
    result = packets[-1]["finished"]
    assert result["calls"] == 5
    assert [m["name"] for m in result["messages"]] == [before["user"]["name"], "策划", "审阅", "策划", "审阅", "策划"]
    assert result["messages"][-1]["summary"] and result["messages"][-1]["text"] == "结论"
    assert all("tools" not in body for body in mock.calls[1:])
    assert "私聊" not in str(mock.calls[1:]) and "私人对话" not in str(mock.calls[1:])
    assert "第一条" in str(mock.calls[2]) and "第四条" in str(mock.calls[5])
    assert "你是第 1 位" in str(mock.calls[1]) and "你是第 2 位" in str(mock.calls[2])
    assert "第 2 轮发言" in str(mock.calls[3]) and "由你汇总" in str(mock.calls[5])
    assert len(request(client, "settings")["chats"]) == 1
    assert request(client, "settings")["usage"] == 6
    assert post(client, "sync")["rev"] == before["rev"]
    saved = read(client, room)
    assert saved["messages"] == result["messages"] and saved["edited"] != room["edited"]
    run(client, room, status=409)
    with site.db() as db:
        blob = db.execute("SELECT data FROM ai_room_posts WHERE room=?", (room["id"],)).fetchone()[0]
        assert "第一条".encode() not in blob
    site.mock = mock = Script("补充")
    assert run(client, saved, "@审阅 请补充")[-1]["finished"]["calls"] == 1
    assert "结论" in str(mock.calls[0]) and "你的名字是 审阅" in str(mock.calls[0])


def test_room_custom_model_selects_one_bot_and_never_imports_personal_notes(models):
    app, client, site, _ = models
    pid = post(client, "sync")["doc"]["home"]
    provider = request(client, "settings")["providers"][0]["id"]
    bot = request(client, "agent-save", name="成本", instruction="只算投入", description="预算",
                  pages=[pid], fixed=True, provider=provider, model="special")["id"]
    room = create(client, "bot-reviewer", bot)
    peer = add(app, client, "peer")
    enable(peer)
    request(peer, "room-save", 409, name="别人的组", members=[bot, "bot-analyst"], leader=bot)
    site.mock = mock = Script(json.dumps({"choice": bot, "pTop": 0.8}), "成本为 10 元")
    result = run(client, room, "费用呢？")[-1]["finished"]
    assert result["calls"] == 2 and result["messages"][-1]["bot"] == bot
    assert mock.calls[0]["model"] == "quill" and mock.calls[1]["model"] == "special"
    assert "预算" in str(mock.calls[0]) and "只算投入" not in str(mock.calls[0])
    assert "只算投入" in str(mock.calls[1]) and pid not in str(mock.calls)
    request(client, "agent-delete", id=bot)
    run(client, read(client, room), status=409)
    assert len(mock.calls) == 2


def test_group_rejects_bad_targets_and_large_budgets_before_billing(models):
    _, client, site, _ = models
    room = create(client)
    for data in (dict(target="outside"), dict(turns=True), dict(turns=0), dict(turns=5), dict(turns=6),
                 dict(summarize="false"), dict(pages=["any"]), dict(agent="bot-analyst"), dict(chat="direct")):
        run(client, room, status=422, **data)
    run(client, room, "@不存在 试写", status=422)
    request(client, "room-save", 422, name="群", members=["bot-analyst"] * 2, leader="bot-analyst")
    request(client, "room-save", 422, name="群", members=["bot-analyst","bot-reviewer"], leader="outside")
    assert len(site.mock.calls) == 0
    site.mock = mock = Script('{"choice":"outside","pTop":0.99}', "负责人回复")
    res = run(client, room)[-1]["finished"]
    assert len(mock.calls) == 2 and res["messages"][-1]["bot"] == "bot-analyst"


def test_room_quota_and_switch_cancel_an_incomplete_exchange(models):
    _, client, site, _ = models
    room = create(client)
    request(client, "prefs", defaults={"dailyLimit": 1})
    site.mock = mock = Script("第一条", "不能发送")
    packets = run(client, room, target="all")
    assert "上限" in packets[-1]["error"] and len(mock.calls) == 1 and not read(client, room)["messages"]
    request(client, "prefs", defaults={"dailyLimit": 0})

    def disable(_):
        with site.db(True) as db:
            db.execute("UPDATE ai_prefs SET data=json_set(data,'$.botRooms',json('false'))")
        return "不应继续"

    site.mock = mock = Script(disable, "不能发送")
    packets = run(client, room, target="all")
    assert "error" in packets[-1] and len(mock.calls) == 1 and "不应继续" not in str(packets)
    enable(client)
    assert read(client, room)["messages"] == []


def test_room_disconnect_cancels_pending_speaker_and_excludes_a_second_tab(models):
    _, client, site, _ = models
    room = create(client)
    entered, stopped = Event(), Event()

    async def blocked():
        entered.set()
        try:
            await asyncio.sleep(15)
            yield b""
        finally:
            stopped.set()

    site.mock = mock = Script(httpcore.Response(200, content=blocked()))
    payload = dict(action="generate", mode="room", room=room["id"], expected=room["edited"],
                   target="all", prompt="先讨论")
    with client.stream("POST", "/api/ai", json=payload) as response:
        assert response.status_code == 200
        lines = response.iter_lines()
        assert "发言" in next(lines)
        assert entered.wait(5)
        conflict = run(client, room, target="all")
        assert "正在讨论" in conflict[-1]["error"]
    assert stopped.wait(5)
    assert not read(client, room)["messages"]
    assert len(mock.calls) == request(client, "settings")["usage"] == 1
    site.mock = Script("恢复发言")
    assert run(client, room, target="bot-reviewer")[-1]["finished"]["calls"] == 1


def test_edit_or_remove_room_rejects_stale_work_and_cannot_revive_it(models):
    _, client, site, _ = models
    room = create(client)
    updated = request(client, "room-save", name="另一标签页的名字", members=["bot-reviewer", "bot-writer"],
                      leader="bot-writer", id=room["id"], expected=room["edited"])
    request(client, "room-delete", 409, id=room["id"], expected=room["edited"])
    run(client, room, status=409)
    assert read(client, room)["name"] == "另一标签页的名字" and not site.mock.calls

    def erase(_):
        with site.db(True) as db:
            db.execute("DELETE FROM ai_rooms WHERE id=?", (room["id"],))
        return "不要落盘"

    site.mock = mock = Script(erase, "不应继续")
    packets = run(client, updated, target="all")
    assert "error" in packets[-1] and "不要落盘" not in str(packets)
    assert len(mock.calls) == 1 and not request(client, "settings")["rooms"]


def test_permissions_and_presets_cannot_start_automatic_or_duplicate_bots(models):
    _, client, _, _ = models
    enable(client)
    pid = post(client, "sync")["doc"]["home"]
    def save(name, **fields):
        return request(client, "agent-save", name=name, instruction="核对", **fields)["id"]

    for bot, code in ((save("策划"), 422), (save("全员"), 422), (save("A@bot"), 422),
                      (save("计划", trigger="schedule", pages=[pid]), 409)):
        request(client, "room-save", code, members=["bot-analyst", bot], leader=bot, name="讨论")


def test_room_route_does_not_run_an_unmentioned_role_or_pass_its_private_prompt(models):
    _, client, site, _ = models
    author = request(client, "agent-save", name="文案", instruction="不应出现在其他角色中的私有指令")["id"]
    room = create(client, "bot-analyst", "bot-reviewer", author)
    site.mock = mock = Script("内容一", "内容二")
    result = run(client, room, "@审阅 @策划 @审阅 看这个问题")[-1]["finished"]
    assert [m["bot"] for m in result["messages"][1:]] == ["bot-reviewer", "bot-analyst"]
    assert "私有指令" not in str(mock.calls) and result["calls"] == 2
    site.mock = mock = Script("小结")
    assert run(client, result, target="summary")[-1]["finished"]["messages"][-1]["summary"]
    assert len(mock.calls) == 1 and "内容二" in str(mock.calls[0])


def invite(owner, *ids, prior=None, status=200, **kw):
    cfg = dict(name="周会讨论", members=["bot-analyst", "bot-reviewer"], leader="bot-analyst", humans=list(ids))
    if prior:
        cfg.update(id=prior["id"], expected=prior["edited"])
    return request(owner, "room-save", status, **{**cfg, **kw})


def say(actor, room, prompt="我也投一票", status=200, **kw):
    return request(actor, "room-post", status, id=room["id"], expected=room["edited"], prompt=prompt, **kw)


def person(actor):
    return post(actor, "me")["user"]


def together(app, owner):
    peer = add(app, owner, "collaborator")
    enable(owner)
    enable(peer)
    room = invite(owner, person(peer)["id"])
    request(peer, "room-join", id=room["id"])
    return peer, read(peer, room)


def test_invitation_has_no_history_and_is_neither_membership_nor_a_general_link(models):
    app, owner, site, _ = models
    peer = add(app, owner, "collaborator")
    outsider = add(app, owner, "outsider")
    uid = person(peer)["id"]
    private = create(owner)
    saved = say(owner, private, "仅群内的项目排期")
    invite(owner, uid, prior=saved, status=422)
    room = invite(owner, uid, prior=saved, shareHistory=True)
    assert request(peer, "settings").get("rooms") is None
    request(peer, "room-join", 403, id=room["id"])
    pending = enable(peer)["rooms"]
    assert len(pending) == 1 and pending[0]["role"] == "invited"
    assert "项目排期" not in str(pending) and "members" not in pending[0]
    assert enable(outsider)["rooms"] == []
    for c in (peer, outsider):
        request(c, "room-get", 404, id=room["id"])
        request(c, "room-get", 404, id=room["id"], since=room["edited"])
        run(c, room, status=404)
        say(c, room, status=404)
    request(outsider, "room-join", 404, id=room["id"])
    request(peer, "room-leave", id=room["id"])
    assert request(peer, "room-list")["rooms"] == []
    request(peer, "room-join", 404, id=room["id"])
    room = invite(owner, uid, prior=read(owner, room), shareHistory=True)
    request(peer, "room-join", id=room["id"])
    current = read(peer, room)
    assert current["role"] == "member" and current["messages"][0]["text"] == "仅群内的项目排期"
    assert current["people"] == read(owner, room)["people"]
    invite(peer, person(outsider)["id"], prior=current, status=403)
    request(peer, "room-delete", 403, id=room["id"], expected=current["edited"])
    request(owner, "room-leave", 403, id=room["id"])
    request(peer, "room-leave", id=room["id"])
    request(peer, "room-get", 404, id=room["id"])
    assert not site.mock.calls and len(read(owner, room)["people"]) == 1


def test_person_messages_are_authenticated_incremental_and_do_not_need_a_model(models):
    app, owner, site, _ = models
    peer, room = together(app, owner)
    assert request(peer, "settings")["providers"] == []
    say(peer, room, status=422, user=person(owner)["id"])
    say(peer, room, status=422, name="群主", bot="bot-analyst")
    # Both requests start at the same version. Neither may overwrite the other.
    first = say(peer, room, "@策划 这里是普通文字")
    second = say(owner, room, "我有补充")
    assert second["intervening"]["messages"] == first["messages"]
    delta = request(owner, "room-get", id=room["id"], since=room["edited"])
    assert delta["delta"] and delta["messages"] == first["messages"] + second["messages"]
    assert [m["user"] for m in delta["messages"]] == [person(peer)["id"], person(owner)["id"]]
    assert first["messages"][0]["name"] == "collaborator"
    assert request(peer, "room-get", id=room["id"], since=second["edited"]) == {"unchanged": True}
    assert read(peer, room)["messages"] == read(owner, room)["messages"] == delta["messages"]
    run(peer, second, status=422)
    assert not site.mock.calls and request(peer, "settings")["usage"] == request(owner, "settings")["usage"] == 0
    assert not request(peer, "settings")["chats"] and not request(owner, "settings")["chats"]
    with site.db() as db:
        assert db.execute("SELECT count(*) FROM chats").fetchone()[0] == 0
        for row in db.execute("SELECT data FROM ai_room_posts WHERE room=?", (room["id"],)):
            assert b"collaborator" not in row[0] and "普通文字".encode() not in row[0]


def test_only_active_workspace_members_can_join_and_old_grants_do_not_return(models):
    app, owner, site, _ = models
    peer, room = together(app, owner)
    uid = person(peer)["id"]
    guest = add(app, owner, "visit", "guest", post(owner, "sync")["doc"]["home"])
    for ids in [[person(guest)["id"]], [uid, uid], ["unknown"], [person(owner)["id"]], [None], [uid] * 51]:
        invite(owner, *ids, status=422)
    request(guest, "room-list", 403)
    post(owner, "role", user=uid, kind="guest")
    post(owner, "role", user=uid, kind="member")
    assert len(read(owner, room)["people"]) == 1
    assert not request(peer, "room-list")["rooms"]
    request(peer, "room-get", 404, id=room["id"])
    invite(owner, uid, prior=read(owner, room))
    post(owner, "disable", user=uid, disabled=True)
    invite(owner, uid, status=422)
    post(owner, "disable", user=uid, disabled=False)
    with site.db() as db:
        assert not db.execute("SELECT 1 FROM ai_room_members WHERE user=?", (uid,)).fetchone()


def test_shared_custom_role_uses_callers_own_provider_and_private_settings_never_travel(models):
    from test_shared_agents import member

    app, owner, site, provider = models
    peer, uid = member(app, owner)
    enable(peer)
    enable(owner)
    pid = post(owner, "sync")["doc"]["home"]
    bot = request(owner, "agent-save", name="复核员", description="私人简介", instruction="私人指令",
                  provider=provider, model="private-model", pages=[pid], fixed=True)["id"]
    opts = dict(members=[bot, "bot-writer"], leader=bot)
    invite(owner, uid, status=422, **opts)
    room = invite(owner, uid, roles={bot: "复核公开数字"}, **opts)
    request(peer, "room-join", id=room["id"])
    view = read(peer, room)
    assert not request(peer, "settings")["agents"]
    assert view["bots"][0]["description"] == "复核公开数字"
    first = say(owner, view, "预算五百")
    res = run(peer, first, "请检查")[-1]["finished"]
    assert res["calls"] == 2 and res["messages"][0]["user"] == uid
    assert all(c[2]["Authorization"] == "Bearer demo-research" for c in site.mock.calls)
    payloads = [json.loads(c[3]) for c in site.mock.calls]
    assert [b["model"] for b in payloads] == ["quill", "quill"]
    for secret in ("private-model", "私人指令", "私人简介", pid, provider):
        assert secret not in str(view) and secret not in str(payloads)
    state = json.loads(payloads[0]["messages"][-1]["content"])["state"]
    assert state["humans_in_room"] == [person(owner)["name"], "sam"] and state["new_message"]["from"] == "sam"
    assert "预算五百" in str(payloads[1]) and "复核公开数字" in str(payloads[1])
    assert request(owner, "settings")["usage"] == 0 and request(peer, "settings")["usage"] == 2
    assert read(owner, room)["messages"] == read(peer, room)["messages"]
    owner_turn = run(owner, res, target=bot)[-1]["finished"]
    assert request(owner, "settings")["usage"] == 1 and owner_turn["calls"] == 1
    assert json.loads(site.mock.calls[-1][3])["model"] == "private-model"
    assert "私人指令" not in site.mock.calls[-1][3].decode()
    request(owner, "agent-delete", id=bot)
    run(peer, owner_turn, status=409)
    assert not read(peer, room)["bots"]
    assert say(peer, owner_turn)["messages"][0]["name"] == "sam"


def test_removal_during_a_paid_turn_prevents_further_calls_or_writes(models):
    from test_shared_agents import member

    app, owner, site, _ = models
    peer, uid = member(app, owner)
    enable(owner)
    enable(peer)
    room = invite(owner, uid)
    request(peer, "room-join", id=room["id"])
    view = read(peer, room)

    def revoke(_):
        with site.db(True) as db:
            db.execute("DELETE FROM ai_room_members WHERE room=? AND user=?", (room["id"], uid))
        return "没有保存的结果"

    site.mock = mock = Script(revoke, "不要发出")
    result = run(peer, view, target="all")
    assert "error" in result[-1] and "没有保存的结果" not in str(result)
    assert len(mock.calls) == request(peer, "settings")["usage"] == 1
    assert read(owner, room)["messages"] == []
    request(peer, "room-get", 404, id=room["id"])
    say(peer, view, status=404)
    say(owner, view, status=409)


def test_owner_can_pause_revoke_and_delete_group_without_resurrecting_grants(models):
    app, owner, site, _ = models
    peer, room = together(app, owner)
    first = say(peer, room)
    enable(owner, False)
    assert not request(peer, "room-list")["rooms"]
    say(peer, first, status=404)
    enable(owner)
    assert read(peer, room)["messages"] == first["messages"]
    invite(owner, prior=room)
    say(peer, first, status=404)
    request(peer, "room-get", 404, id=room["id"])
    again = invite(owner, person(peer)["id"], prior=read(owner, room), shareHistory=True)
    request(peer, "room-get", 404, id=room["id"])
    request(owner, "room-delete", id=room["id"], expected=again["edited"])
    with site.db() as db:
        for table in ("ai_rooms", "ai_room_members", "ai_room_posts"):
            assert not db.execute("SELECT 1 FROM " + table).fetchone()
    assert not request(peer, "room-list")["rooms"]


def test_history_pages_do_not_repeat_or_skip_appends(models):
    app, owner, _, _ = models
    peer, room = together(app, owner)
    for i in range(64):
        say(peer if i % 2 else owner, room, str(i))
    latest = read(peer, room)
    older = request(peer, "room-get", id=room["id"], before=latest["before"])
    assert len(latest["messages"]) == 60 and "before" not in older
    assert [int(m["text"]) for m in older["messages"] + latest["messages"]] == list(range(64))
    request(peer, "room-get", 409, id=room["id"], since=True)
    request(peer, "room-get", 409, id=room["id"], before=-1)


def test_human_post_during_inference_preserves_both_exchanges(models):
    app, owner, site, _ = models
    peer, room = together(app, owner)
    started, release = Event(), Event()

    from concurrent.futures import ThreadPoolExecutor
    from lab.fake_provider import response, wire

    async def in_flight():
        started.set()
        assert await asyncio.to_thread(release.wait, 10)
        yield wire(response(dict(role="assistant", content="我先给一份建议")))

    site.mock = Script(httpcore.Response(200, content=in_flight()))

    with ThreadPoolExecutor(max_workers=1) as pool:
        turn = pool.submit(run, owner, room, "请建议", target="bot-reviewer")
        try:
            assert started.wait(5)
            during = say(peer, room, "同步补充")
        finally:
            release.set()
        packet = turn.result(timeout=10)[-1]
        assert "finished" in packet, packet
        result = packet["finished"]
    assert result["intervening"]["messages"] == during["messages"]
    assert read(owner, room)["messages"] == during["messages"] + result["messages"]


def test_room_membership_and_encryption_survive_offline_backup_without_a_model(server, tmp_path):
    import sqlite3

    from cryptography.fernet import Fernet, InvalidToken
    from team.maintenance import copy_site

    app, owner, site = server
    peer, room = together(app, owner)
    msg = deliver(peer, room, "只在加密存档中", "backup-101", target="human")["messages"]
    backup, restored = tmp_path / "copy", tmp_path / "restored"
    assert copy_site(site.root, backup)["vault_required"]
    wrong = tmp_path / "wrong"
    wrong.write_bytes(Fernet.generate_key())
    with pytest.raises(InvalidToken):
        copy_site(backup, restored, restore=True, vault=wrong)
    copy_site(backup, restored, restore=True, vault=site.keyfile)
    with sqlite3.connect(restored / "team.sqlite3") as db:
        assert not db.execute("PRAGMA foreign_key_check").fetchall()
        assert db.execute("SELECT user,joined FROM ai_room_members").fetchone() == (person(peer)["id"], 1)
        assert site.open(db.execute("SELECT data FROM ai_room_posts").fetchone()[0]) == msg
        assert db.execute("SELECT nonce, attempts, answered FROM ai_room_sends").fetchone() == ("backup-101", 0, 0)
        assert db.execute("SELECT count(*) FROM sessions").fetchone()[0] == 0


def test_child_rooms_are_independent_from_primary_membership_and_quotas(tmp_path):
    from test_workspace_usage import _env, _join_bob, _post

    _, app, owner, _, prefix, _, home = _env(tmp_path)
    peer, uid, _ = _join_bob(app, owner, prefix, home)
    primary = add(app, owner, "primary")
    enable(owner)

    def child(actor, action, code=200, **params):
        return _post(actor, "/api/ai", action, code, prefix=prefix, **params)

    for client in (owner, peer):
        child(client, "prefs", defaults={"botRooms": True})
    form = dict(name="副工作区讨论", members=["bot-analyst", "bot-writer"], leader="bot-writer")
    child(owner, "room-save", 422, **form, humans=[person(primary)["id"]])
    key = child(owner, "room-save", **form, humans=[uid])["id"]
    assert child(peer, "room-list")["rooms"][0]["role"] == "invited"
    child(peer, "room-join", id=key)
    view = child(peer, "room-get", id=key)
    saved = child(peer, "room-post", id=key, expected=view["edited"], prompt="只有副空间")
    assert child(owner, "room-get", id=key)["messages"] == saved["messages"]
    assert request(owner, "room-list")["rooms"] == []
    request(owner, "room-get", 404, id=key)
    assert request(owner, "settings")["usage"] == 0


# The current composer commits text first, then requests an independent reply.
def deliver(c, room, prompt, nonce, status=200, target="bot-analyst", **kw):
    return request(c, "room-post", status, id=room["id"], expected=room["edited"],
                   prompt=prompt, target=target, nonce=nonce, **kw)


def respond(c, room, nonce, status=200, attempt=1, **kw):
    return request(c, "generate", status, mode="room", room=room["id"], post=nonce, attempt=attempt, **kw)


def test_duplicate_delivery_does_not_duplicate_text_or_model_calls(models):
    app, owner, site, _ = models
    peer, room = together(app, owner)
    post1 = deliver(owner, room, "给个建议", "request-1")
    assert post1["messages"] == read(peer, room)["messages"]
    assert not site.mock.calls
    again = deliver(owner, room, "给个建议", "request-1")
    assert again["edited"] == post1["edited"] and again["messages"] == post1["messages"]
    deliver(owner, room, "改问题", "request-1", 409)
    respond(peer, room, "request-1", 404)
    respond(owner, room, "request-1", 422, prompt="伪造别人的话")
    respond(owner, room, "request-1", 409, attempt=2)
    result = respond(owner, room, "request-1")
    assert result[-1]["finished"]["calls"] == 1
    assert any(p.get("activity", {}).get("phase") == "posted" for p in result)
    respond(owner, room, "request-1", 409)
    respond(owner, room, "request-1", 409, attempt=2)
    confirmed = deliver(owner, room, "给个建议", "request-1")
    assert confirmed["answered"] and confirmed["attempts"] == 1
    assert len(site.mock.calls) == 1 and len(read(owner, room)["messages"]) == 2
    deliver(peer, room, "只发文字", "request-2", target="human")
    respond(peer, room, "request-2", 422)
    assert request(peer, "settings")["usage"] == 0


def test_quote_is_resolved_from_visible_room_and_reaches_the_speaker(models):
    app, owner, site, _ = models
    peer, room = together(app, owner)
    line = deliver(peer, room, "试行两周", "plain-101", target="human")["messages"][0]
    other = create(owner)
    deliver(owner, other, "解释", "test-1234", 404, quote=line["key"])
    deliver(owner, room, "解释", "test-1234", 422, quote={"text": "伪造"})
    msg = deliver(owner, room, "解释", "quote-101", quote=line["key"])["messages"][0]
    assert msg["quote"]["name"] == "collaborator" and msg["quote"]["text"] == line["text"]
    site.mock = Script("建议试行后复盘")
    assert respond(owner, room, "quote-101")[-1]["finished"]["calls"] == 1
    payload = json.loads(site.mock.calls[0]["messages"][-1]["content"])
    assert payload["quoted_message"] == {"from": "collaborator", "text": "试行两周"}
    assert read(peer, room)["messages"][-1]["source"] == msg["key"]


def test_failed_speaker_preserves_text_and_finished_replies_and_allows_new_text(models):
    _, owner, site, _ = models
    room = create(owner)
    site.mock = Script("第一次成功", httpcore.Response(503), httpcore.Response(503), "重试成功")
    deliver(owner, room, "开会", "failing-001", target="all")
    assert "error" in respond(owner, room, "failing-001")[-1]
    assert [m["text"] for m in read(owner, room)["messages"]] == ["开会", "第一次成功"]
    deliver(owner, room, "下一条", "failing-002")
    assert "error" in respond(owner, room, "failing-002")[-1]
    retry = deliver(owner, room, "下一条", "failing-002")
    assert retry["attempts"] == 1 and not retry["answered"]
    assert respond(owner, room, "failing-002", attempt=2)[-1]["finished"]["calls"] == 1
    assert [m["text"] for m in read(owner, room)["messages"]] == ["开会", "第一次成功", "下一条", "重试成功"]


def test_stream_and_queued_followup_allow_live_interleaving_by_sender_and_peer(models):
    from concurrent.futures import ThreadPoolExecutor

    app, owner, site, _ = models
    peer, room = together(app, owner)
    release = Event()

    async def slow_reply():
        yield b'data: {"choices":[{"delta":{"content":"step-"}}]}\n\n'
        assert await asyncio.to_thread(release.wait, 15)
        yield b'data: {"choices":[{"delta":{"content":"one"}}]}\n\ndata: [DONE]\n\n'

    site.mock = Script(httpcore.Response(200, content=slow_reply()), "答第二条")
    first = deliver(owner, room, "第一条", "my-send-1")
    payload = dict(action="generate", mode="room", room=room["id"], post="my-send-1")
    with owner.stream("POST", "/api/ai", json=payload) as response:
        assert response.status_code == 200
        stream = response.iter_lines()
        assert json.loads(next(stream))["activity"]["phase"] == "start"
        assert json.loads(next(stream))["activity"]["delta"] == "step-"
        with ThreadPoolExecutor(max_workers=1) as pool:
            try:
                live = request(peer, "room-get", id=room["id"], live=True, since=first["edited"])
                assert live["unchanged"] and live["typing"]["bot"] == "bot-analyst"
                second = deliver(owner, room, "第二条", "my-send-2", target="bot-reviewer")
                queued = pool.submit(respond, owner, room, "my-send-2")
                deliver(peer, room, "第三条", "my-send-3", target="human")
                assert len(site.mock.calls) == 1
                current = read(peer, room)
                assert [m["text"] for m in current["messages"]] == ["第一条", "第二条", "第三条"]
                assert second["messages"][0]["key"] == current["messages"][1]["key"]
            finally:
                release.set()
            result = [json.loads(x) for x in stream]
            assert result[-1]["finished"]["calls"] == 1
            assert queued.result(timeout=12)[-1]["finished"]["calls"] == 1
    current = read(peer, room)
    assert [m["text"] for m in current["messages"]] == ["第一条", "第二条", "第三条", "step-one", "答第二条"]
    assert len({m["key"] for m in current["messages"]}) == 5
    assert "第三条" in str(site.mock.calls[1]) and "step-one" in str(site.mock.calls[1])
    assert not request(peer, "room-get", id=room["id"], live=True).get("typing")


def test_stopping_live_answer_keeps_the_question_and_skips_later_speakers(models):
    _, owner, site, _ = models
    room = create(owner)
    stopped = Event()

    async def live():
        try:
            yield b'data: {"choices":[{"delta":{"content":"preview"}}]}\n\n'
            await asyncio.sleep(20)
        finally:
            stopped.set()

    site.mock = Script(httpcore.Response(200, content=live()), "不可生成")
    deliver(owner, room, "能看到我吗", "stopped-1", target="all")
    data = dict(action="generate", mode="room", room=room["id"], post="stopped-1")
    with owner.stream("POST", "/api/ai", json=data) as response:
        lines = response.iter_lines()
        assert "正在发言" in next(lines)
        assert "preview" in next(lines)
    assert stopped.wait(5)
    assert len(site.mock.calls) == 1
    assert [m["text"] for m in read(owner, room)["messages"]] == ["能看到我吗"]


def test_no_new_audience_can_trigger_a_reply_to_an_older_post(models):
    app, owner, site, _ = models
    peer, room = together(app, owner)
    deliver(owner, room, "第一条", "revision-1")
    invite(owner, prior=read(owner, room))
    respond(owner, room, "revision-1", 409)
    request(peer, "room-get", 404, id=room["id"], live=True)
    assert not site.mock.calls
    latest = read(owner, room)
    request(owner, "room-delete", id=room["id"], expected=latest["edited"])
    with site.db() as db:
        assert not db.execute("SELECT 1 FROM ai_room_sends").fetchone()


def test_waiting_member_wakes_on_commit_and_loses_access_immediately_on_removal(models):
    from concurrent.futures import ThreadPoolExecutor
    from time import monotonic, sleep

    app, owner, site, _ = models
    peer, room = together(app, owner)
    key = room["id"]

    def listen(version, status=200):
        future = pool.submit(request, peer, "room-get", status, id=key, since=version, live=True, listen=True)
        deadline = monotonic() + 3
        while not site.test_worker.room_listeners.get(key) and not future.done() and monotonic() < deadline:
            sleep(0.01)
        assert site.test_worker.room_listeners.get(key)
        return future

    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = listen(room["edited"])
        commit = deliver(owner, room, "有新消息", "listen-1", target="human")
        assert pending.result(timeout=2)["messages"] == commit["messages"]
        pending = listen(commit["edited"], 404)
        invite(owner, prior=read(owner, room))
        assert pending.result(timeout=2)["error"]
        assert key not in site.test_worker.room_listeners


def test_queued_answer_rechecks_access_without_charging_a_removed_member(models):
    app, owner, site, _ = models
    peer, room = together(app, owner)
    request(peer, "provider", name="Peer", base="https://provider.example/v1", secret="demo-research",
            models=["quill"], defaults={"agent": {"model": "quill"}})
    release = Event()

    async def paused():
        yield b'data: {"choices":[{"delta":{"content":"first"}}]}\n\n'
        assert await asyncio.to_thread(release.wait, 15)
        yield b'data: {"choices":[{"delta":{"content":"last"}}]}\n\ndata: [DONE]\n\n'

    site.mock = Script(httpcore.Response(200, content=paused()), "不应调用")
    deliver(owner, room, "先发", "owner-101")
    payload = dict(action="generate", mode="room", room=room["id"])
    with owner.stream("POST", "/api/ai", json=dict(payload, post="owner-101")) as active:
        a = active.iter_lines()
        event = json.loads(next(a))["activity"]
        assert event["phase"] == "start" and json.loads(next(a))["activity"]["delta"] == "first"
        deliver(peer, room, "排队中", "peer-101")
        with peer.stream("POST", "/api/ai", json=dict(payload, post="peer-101")) as waiting:
            b = waiting.iter_lines()
            try:
                assert json.loads(next(b))["activity"]["phase"] == "queued"
                assert request(peer, "room-get", live=True, id=room["id"])["typing"]["token"] == event["token"]
                invite(owner, prior=read(owner, room))
                request(peer, "room-get", 404, live=True, id=room["id"])
                assert "typing" not in request(owner, "room-get", live=True, id=room["id"])
            finally:
                release.set()
            assert "error" in json.loads(list(a)[-1])
            assert "error" in json.loads(list(b)[-1])
    assert request(peer, "settings")["usage"] == 0 and len(site.mock.calls) == 1
    assert [m["text"] for m in read(owner, room)["messages"]] == ["先发", "排队中"]
    assert not site.test_worker.room_runs


def test_inbox_previews_only_for_active_rooms_on_explicit_list_reads(models):
    app, owner, site, _ = models
    peer = add(app, owner, "reader")
    enable(owner)
    enable(peer)
    group = invite(owner, person(peer)["id"])
    message = "这句话只给群成员看"
    sent = deliver(owner, group, message * 22, "private-01", target="human")
    assert not request(peer, "room-list", preview=True)["previews"]
    assert message not in str(request(owner, "settings"))
    assert message not in str(request(owner, "room-list"))
    request(peer, "room-join", id=group["id"])
    inbox = request(peer, "room-list", preview=True)
    line = inbox["previews"][group["id"]]
    assert line["user"] == person(owner)["id"] and line["stamp"] == sent["edited"]
    assert line["text"] == (message * 22)[:120]
    revisions = {r["id"]: r["edited"] for r in inbox["rooms"]}
    assert request(peer, "room-list", preview=True, known=revisions)["previews"] == {}
    current = read(owner, group)
    site.mock = Script("新的回复")
    deliver(owner, current, "简报", "private-02")
    respond(owner, current, "private-02")
    updated = request(peer, "room-list", preview=True, known=revisions)["previews"][group["id"]]
    assert updated["name"] == "策划" and updated["text"] == "新的回复"
    invite(owner, prior=read(owner, group))
    assert request(peer, "room-list", preview=True) == {"rooms": [], "previews": {}}
