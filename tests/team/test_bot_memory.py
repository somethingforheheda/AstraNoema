"""A Bot's memory and selected skills cross only authorized boundaries."""
import json
import sqlite3

import httpcore
import pytest
from conftest import add, post, request
from test_agent_graph import Script
from test_bot_rooms import create, deliver, enable, invite, person, read, respond, say, together
from test_shared_agents import member

from team.bot_memory import MAX_SKILLS, RECENT, recall

PLAN, REVIEW = "bot-analyst", "bot-reviewer"


def profile(client, bot=PLAN, status=200):
    return request(client, "room-profile", status, bot=bot)


def change(client, bot=PLAN, status=200, expected=None, **patch):
    if expected is None:
        expected = profile(client, bot)["version"]
    return request(client, "room-profile-save", status, bot=bot, expected=expected, **patch)


def skill(client, name, **options):
    data = request(client, "skill", name=name, prompt=f"按{name}方法处理", **options)
    return next(item for item in data["skills"] if item["name"] == name)


def ask(client, room, nonce, line="给我建议", target=PLAN):
    deliver(client, room, line, nonce, target=target)
    return respond(client, room, nonce)


def context(site, i=-1):
    return json.loads(site.mock.calls[i]["messages"][-1]["content"])


def test_profiles_follow_ids_across_rename_new_room_and_room_deletion(models):
    app, owner, site, _ = models
    profile(owner, status=403)
    enable(owner)
    bot = request(owner, "agent-save", name="小林", instruction="帮忙起名")["id"]
    first = create(owner, bot, PLAN)
    other = add(app, owner, "another")
    enable(other)
    profile(other, bot, 409)
    change(other, remember=dict(text="其他人的策划", shared=True))
    site.mock = Script("收到", "叫星桥", "我没听说过")
    result = ask(owner, first, "memory-01", "@小林 记住：我的项目代号是星桥", bot)
    assert result[-1]["finished"]["remembered"] == ["小林"]
    state = profile(owner, bot)
    assert [m["text"] for m in state["memories"]] == ["我的项目代号是星桥"]
    assert profile(owner)["memories"] == []
    assert "星桥" not in str(request(owner, "settings"))
    assert "星桥" not in str(request(owner, "room-profiles"))
    request(owner, "room-delete", id=first["id"], expected=read(owner, first)["edited"])
    request(owner, "agent-save", id=bot, name="新名字", instruction="负责代号")
    assert profile(owner, bot) == state
    second = create(owner, PLAN, bot)
    ask(owner, second, "memory-02", "项目叫什么？", bot)
    assert context(site)["recent"] == []
    assert context(site)["long_term_memory"] == ["我的项目代号是星桥"]
    ask(owner, second, "memory-03")
    assert "long_term_memory" not in context(site)
    assert "其他人的策划" not in str(site.mock.calls)
    request(owner, "agent-delete", id=bot)
    with site.db() as db:
        assert not db.execute("SELECT 1 FROM ai_bot_profiles WHERE bot=?", (bot,)).fetchone()
    new = request(owner, "agent-save", name="新名字", instruction="同名新 Bot")["id"]
    assert new != bot and profile(owner, new)["memories"] == []


def test_per_bot_context_is_bounded_and_reset_does_not_remove_posts_or_memories(models):
    _, owner, site, _ = models
    room = create(owner)
    change(owner, remember=dict(text="长久约定", shared=False))
    for i in range(RECENT + 4):
        say(owner, room, f"短期内容-{i}", nonce=f"memory-line-{i}", target="human")
    def recent(key):
        return request(owner, "room-context", id=room["id"], bot=key)
    state = recent(PLAN)
    assert len(state["recent"]) == RECENT and state["recent"][0]["text"] == "短期内容-4"
    request(owner, "room-context-clear", 409, id=room["id"], bot=PLAN, expected=room["edited"])
    cleared = request(owner, "room-context-clear", id=room["id"], bot=PLAN, expected=state["edited"])
    assert cleared["recent"] == [] and recent(REVIEW) == state
    assert len(read(owner, room)["messages"]) == RECENT + 4
    site.mock = Script("好的", "可以", "不在这里")
    ask(owner, room, "context-01")
    assert not context(site)["recent"] and context(site)["long_term_memory"] == ["长久约定"]
    ask(owner, room, "context-02", target=REVIEW)
    assert "短期内容" in str(context(site)["recent"]) and "long_term_memory" not in context(site)
    another = create(owner)
    ask(owner, another, "context-03", target=REVIEW)
    assert context(site)["recent"] == []


def test_profile_optimistic_edits_pause_forget_and_clear(models):
    _, owner, site, _ = models
    room = create(owner)
    first = change(owner, remember=dict(text="原来的偏好", shared=False))
    change(owner, expected=0, clear=True, status=409)
    change(owner, status=422, enabled="yes")
    change(owner, status=422, remember={"text": "缺少范围"})
    change(owner, status=422, remember={"text": "a" * 501, "shared": True})
    change(owner, status=422, clear=False)
    change(owner, status=422, unknown=True)
    change(owner, status=422, enabled=True, automatic=True)
    change(owner, status=422, remember=dict(text="原来的偏好", shared=False))
    assert profile(owner) == first
    key = first["memories"][0]["id"]
    edited = change(owner, remember=dict(id=key, text="改为简短回复", shared=True))
    assert edited["memories"][0]["id"] == key and edited["memories"][0]["shared"]
    change(owner, enabled=False)
    site.mock = Script("收到", "✓")
    ask(owner, room, "pause-001", "记住我会敲鼓")
    assert "long_term_memory" not in context(site)
    assert profile(owner)["memories"] == edited["memories"]
    change(owner, enabled=True)
    ask(owner, room, "pause-002")
    assert context(site)["long_term_memory"] == ["改为简短回复"]
    change(owner, status=404, forget="other")
    assert not change(owner, forget=key)["memories"]
    change(owner, remember=dict(text="手动添加", shared=True))
    assert not change(owner, clear=True)["memories"]
    assert request(owner, "settings")["usage"] == 2


def test_sharing_private_and_workspace_skills_and_bot_facts(models):
    app, owner, site, _ = models
    peer, pid = member(app, owner)
    enable(peer)
    enable(owner)
    public = skill(owner, "会议复核", workspace=True, options={"description": "复核会议的决议"})
    secret = skill(owner, "个人算法", workspace=False)
    directed = skill(owner, "指定可见", members=[pid])
    change(owner, skills=["proof", public["id"], secret["id"], directed["id"]])
    change(owner, remember=dict(text="私密偏好", shared=False))
    change(owner, remember=dict(text="公开约定", shared=True))
    outsider = add(app, owner, "later-member")
    for account, names in [(peer, {"会议复核", "指定可见"}), (outsider, {"会议复核"})]:
        visible = [s for s in request(account, "settings")["skills"] if not s.get("builtin")]
        assert {s["name"] for s in visible} == names
    room = invite(owner, pid)
    request(peer, "room-join", id=room["id"])
    shared = read(peer, room)
    assert not profile(peer)["memories"] and not profile(peer)["skills"]
    request(peer, "room-context", 403, id=room["id"], bot=PLAN)
    request(peer, "room-context-clear", 403, id=room["id"], bot=PLAN, expected=shared["edited"])
    change(peer, status=403, skills=[secret["id"]])
    site.mock = Script("群里可以看到", "私人回复", "另一个 Bot")
    ask(peer, shared, "shared-101", "记住这句话")
    data = context(site)
    assert data["long_term_memory"] == ["公开约定"]
    assert [s["name"] for s in data["skills"]] == ["校对", "会议复核"]
    assert data["skills"][1]["scope"] == "复核会议的决议"
    assert "私密偏好" not in str(site.mock.calls) and "个人算法" not in str(site.mock.calls)
    assert len(profile(owner)["memories"]) == 2
    private = create(owner)
    ask(owner, private, "shared-102")
    assert set(context(site)["long_term_memory"]) == {"私密偏好", "公开约定"}
    assert [s["name"] for s in context(site)["skills"]] == ["校对", "会议复核", "个人算法", "指定可见"]
    assert "tools" not in site.mock.calls[-1]
    ask(owner, private, "shared-103", target=REVIEW)
    assert "skills" not in context(site) and "long_term_memory" not in context(site)
    assert request(peer, "settings")["usage"] == 1 and request(owner, "settings")["usage"] == 2


def test_skill_withdrawal_invalidates_attachments_and_a_late_run(models):
    app, owner, site, _ = models
    author = add(app, owner, "author")
    s = skill(author, "公开技能", workspace=True)
    room = create(owner)
    change(owner, skills=[s["id"]])
    for value in [[s["id"]] * 2, "proof", ["ghost"] * (MAX_SKILLS + 1), [None]]:
        change(owner, status=422, skills=value)
    request(author, "skill", 422, name="冲突", prompt="冲突", workspace=True, members=[person(owner)["id"]])
    request(author, "skill", 422, name="错误", prompt="错误", workspace=1)
    request(author, "skill", 409, id=s["id"], expected=0, name=s["name"], prompt=s["prompt"])
    def revoke(_):
        with site.db(True) as db:
            db.execute("UPDATE skills SET options=json_set(options,'$.workspace',json('false')) WHERE id=?", (s["id"],))
        return "请不要保存这条过期回复"
    site.mock = Script(revoke, "第二条答案")
    packets = ask(owner, room, "revoke-101")
    assert "error" in packets[-1] and "过期回复" not in str(packets)
    assert not profile(owner)["skills"]
    assert "公开技能" not in str(request(owner, "settings"))
    ask(owner, room, "revoke-102")
    assert "skills" not in context(site)
    assert len(read(owner, room)["messages"]) == 3


def test_recall_matches_older_facts_and_recent_corrections():
    facts = [dict(text="内部代号为海风"), *[dict(text="周记第" + str(n)) for n in range(30)]]
    matches = recall(facts, "我们的内部代号是什么？")
    assert matches[0] == facts[0]["text"] and matches[1] == facts[-1]["text"]
    assert len(matches) == 12 and sum(map(len, matches)) <= 4000


def test_memory_control_words_are_hidden_and_only_exact_owner_excerpts_persist(models):
    _, owner, site, _ = models
    room = create(owner)
    async def partial():
        for part in ("  [", "[MEM", "ORY:我的偏好", "是短句。]", "]\n", "**没问", "题**"):
            payload = json.dumps({"choices": [{"delta": {"content": part}}]})
            yield f"data: {payload}\n\n".encode()
        yield b"data: [DONE]\n\n"
    site.mock = Script(httpcore.Response(200, content=partial()), "[[MEMORY:模型捏造]]\n知道了",
                       "[[MEMORY:仅在本轮使用]]\n[[SILENT]]", "[[SILENT]]", "[[MEMORY:从现在起叫我小星]]",
                       "[[MEMORY:临时资料]]\n不保存", "记住了")
    result = ask(owner, room, "capture-01", "我的偏好是短句。")
    assert result[-1]["finished"]["remembered"] == ["策划"]
    assert "MEMORY:" not in str(result)
    assert read(owner, room)["messages"][-1]["text"] == "**没问题**"
    ask(owner, room, "capture-02")
    assert context(site)["long_term_memory"] == ["我的偏好是短句。"]
    assert "模型捏造" not in str(read(owner, room))
    silent = ask(owner, room, "capture-03", "仅在本轮使用", target="natural")
    assert "remembered" not in silent[-1]["finished"]
    one = ask(owner, room, "capture-04", "从现在起叫我小星")
    assert one[-1]["finished"]["remembered"] == ["策划"]
    assert read(owner, room)["messages"][-1]["user"] == person(owner)["id"]
    assert deliver(owner, room, "从现在起叫我小星", "capture-04")["answered"]
    assert [x["text"] for x in profile(owner)["memories"]] == ["我的偏好是短句。", "从现在起叫我小星"]
    change(owner, automatic=False)
    ask(owner, room, "capture-05", "临时资料")
    assert "MEMORY:" not in str(site.mock.calls[-1]["messages"])
    ask(owner, room, "capture-06", "@策划 请记住 报告要简洁")
    assert [x["text"] for x in profile(owner)["memories"]] == ["我的偏好是短句。", "从现在起叫我小星", "报告要简洁"]
    assert request(owner, "settings")["usage"] == 7


@pytest.mark.parametrize("operation", ["clear", "reset", "parallel"])
def test_forgetting_during_model_io_and_concurrent_rooms_are_serialized(models, operation):
    import asyncio
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    _, owner, site, _ = models
    room, second = create(owner), create(owner)
    change(owner, remember=dict(text="原来的约定", shared=False))
    started, release = Event(), Event()

    async def late():
        started.set()
        assert await asyncio.to_thread(release.wait, 12)
        yield b'data: {"choices":[{"delta":{"content":"late"}}]}\n\ndata: [DONE]\n\n'

    site.mock = Script(httpcore.Response(200, content=late()), "收到")
    first = deliver(owner, room, "记住命名方式", "in-flight-01")
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(respond, owner, room, "in-flight-01")
        try:
            assert started.wait(5)
            if operation == "clear":
                change(owner, clear=True)
            elif operation == "reset":
                request(owner, "room-context-clear", id=room["id"], expected=first["edited"], bot=PLAN)
            else:
                ask(owner, second, "in-flight-02", "记住排期方式")
        finally:
            release.set()
        result = pending.result(timeout=8)
    facts = [f["text"] for f in profile(owner)["memories"]]
    if operation == "parallel":
        assert "finished" in result[-1]
        assert facts == ["原来的约定", "排期方式", "命名方式"]
    else:
        assert "error" in result[-1] and "late" not in str(result)
        assert len(read(owner, room)["messages"]) == 1
        assert facts == ([] if operation == "clear" else ["原来的约定"])


def test_bot_only_backup_uses_original_vault_and_keeps_all_records(server, tmp_path):
    from cryptography.fernet import Fernet, InvalidToken
    from team.maintenance import copy_site

    _, owner, site = server
    enable(owner)
    change(owner, skills=["proof"])
    change(owner, remember=dict(text="已加密的长期记忆", shared=True))
    backup, restored = tmp_path / "copy", tmp_path / "restored"
    assert copy_site(site.root, backup)["vault_required"]
    wrong = tmp_path / "wrong"
    wrong.write_bytes(Fernet.generate_key())
    with pytest.raises(InvalidToken):
        copy_site(backup, restored, restore=True, vault=wrong)
    copy_site(backup, restored, restore=True, vault=site.keyfile)
    with sqlite3.connect(restored / "team.sqlite3") as db:
        assert not db.execute("PRAGMA foreign_key_check").fetchall()
        sealed, = db.execute("SELECT data FROM ai_bot_profiles").fetchone()
        assert "已加密的长期记忆".encode() not in sealed
        data = site.open(sealed)
        assert data["skills"] == ["proof"] and data["memories"][0]["text"] == "已加密的长期记忆"


def test_memory_and_catalog_follow_the_current_workspace_only(tmp_path):
    from test_workspace_usage import _env, _post

    _, _, owner, _, prefix, _, _ = _env(tmp_path)
    enable(owner)
    change(owner, remember=dict(text="主工作区", shared=True))
    skill(owner, "主工作区技能", workspace=True)
    def child(action, **params):
        return _post(owner, "/api/ai", action, 200, prefix=prefix, **params)
    child("prefs", defaults={"botRooms": True})
    initial = child("room-profile", bot=PLAN)
    assert not initial["memories"] and not initial["version"]
    assert not [s for s in child("settings")["skills"] if not s.get("builtin")]
    child("room-profile-save", bot=PLAN, expected=0, remember=dict(text="副工作区", shared=True))
    assert [m["text"] for m in profile(owner)["memories"]] == ["主工作区"]


def test_daily_requests_do_not_trigger_learning_or_persist_a_guessed_fact(models):
    _, owner, site, _ = models
    room = create(owner)
    lines = ["谢谢各位，大家辛苦啦。", "下周的会议改到周三", "帮我写一条十一字标语", "我喜欢抹茶，这次不用记。",
             "我的生日是什么？", "我以后用的密码是示例", "请不要记住我的偏好"]
    site.mock = Script(*(f"[[MEMORY:{line}]]\n收到" for line in lines))
    for index, line in enumerate(lines):
        packets = ask(owner, room, f"everyday-{index}", line)
        assert "remembered" not in packets[-1]["finished"]
        assert "MEMORY:" not in str(packets)
        assert "MEMORY:" not in site.mock.calls[-1]["messages"][0]["content"]
    assert not profile(owner)["memories"]


def test_legacy_visibility_retained_and_publishing_never_transfers_with_skill_files(models):
    app, owner, _, _ = models
    private = skill(owner, "原有技能")
    shared = skill(owner, "公开技能", workspace=True)
    peer = add(app, owner, "later")
    request(owner, "skill", id=private["id"], name=private["name"], prompt="旧编辑器保存")
    visible = [s for s in request(peer, "settings")["skills"] if not s.get("builtin")]
    assert len(visible) == 1 and visible[0]["id"] == shared["id"]
    exported = request(owner, "skill-export", skillFile={k: shared[k] for k in ("name", "prompt", "options")})
    draft = request(owner, "skill-import", **exported)
    assert not {"workspace", "members", "id", "author"} & draft.keys()
    request(owner, "skill", 422, name="可见范围", prompt="不应通过", options={"workspace": True})
    request(peer, "skill", 403, id=shared["id"], name="无权编辑", prompt="无权编辑")
    request(peer, "delete-skill", 403, id=shared["id"])
    request(owner, "skill", id=shared["id"], expected=shared["edited"],
            name="不再公开", prompt="仅我自己", workspace=False)
    assert not [s for s in request(peer, "settings")["skills"] if not s.get("builtin")]
