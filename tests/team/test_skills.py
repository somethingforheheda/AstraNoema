"""Instruction-only skills in disposable workspaces, using the local model fixture."""

import asyncio
import json
import re
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager

import httpcore
import pytest
from conftest import add, post, public, request
from test_ai import model_requests


def custom(response):
    return [s for s in response["skills"] if not s.get("builtin")]


def shared(app, owner):
    author = add(app, owner, "writer")
    audience = [post(owner, "me")["user"]["id"]]
    data = {"name": "短段落", "prompt": "保留数字，每段只有一句。", "members": audience}
    (item,) = custom(request(author, "skill", **data))
    return author, dict(data, id=item["id"])


def test_file_conversion_is_a_draft_until_saved_and_does_not_copy_access(models):
    _, owner, _, _ = models
    source = "---\nname: tidy\ndescription: 保留示例\nlicense: MIT\n---\n\n  逐句处理  \n\n```\n正文\n```\n"
    draft = request(owner, "skill-import", source=source)
    assert not custom(request(owner, "settings"))
    assert draft["prompt"].startswith("  逐句处理  \n\n")
    request(owner, "skill-import", 422, source=source.replace("license:", "allowed-tools:"))
    request(owner, "skill-export", 422, skillFile={**draft, "members": ["other"]})
    draft["name"] = "中文名称"
    draft["options"].update(page=False, meeting=True)
    (saved,) = custom(request(owner, "skill", **draft))
    (after,) = custom(request(owner, "settings"))
    assert after == saved and not after["members"] and after["prompt"] == draft["prompt"]
    exported = request(owner, "skill-export", skillFile=draft)
    assert request(owner, "skill-import", **exported) == draft
    assert len(custom(request(owner, "settings"))) == 1


def test_all_builtin_prompts_are_the_actual_writing_instructions(models):
    _, owner, site, _ = models
    entries = request(owner, "settings")["skills"]
    assert [s["id"] for s in entries[:4]] == ["improve", "proof", "explain", "format"]
    assert {s["id"] for s in entries} == {
        "improve",
        "proof",
        "explain",
        "format",
        "shorten",
        "longer",
        "translate",
        "summary",
        "todos",
        "continue",
        "tone",
        "formula",
        "fill",
        "meeting",
    }
    for entry in entries:
        assert entry["builtin"] and entry["name"] and entry["prompt"]
        assert 0 < len(entry["options"]["description"]) <= 1024
        assert re.fullmatch("[a-z0-9]+(?:-[a-z0-9]+)*", entry["options"]["skillName"])
        packets = request(owner, "generate", skill=entry["id"], selected="示例选区", stream=False)
        assert "finished" in packets[-1]
        system = json.loads(model_requests(site)[-1])["messages"][0]["content"]
        assert system.endswith("\n" + entry["prompt"])
    request(owner, "skill", 403, id="proof", name="覆盖", prompt="覆盖")
    request(owner, "delete-skill", 403, id="proof")
    assert request(owner, "settings")["skills"] == entries


def test_metadata_roundtrip_legacy_edit_and_explicit_clear(server):
    _, owner, _ = server
    original = {"name": "项目回顾", "prompt": "从事实开始。\n\n列出下一步。"}
    (item,) = custom(request(owner, "skill", **original))
    assert item["options"] == {"page": True, "chat": True, "meeting": False}
    data = dict(original, id=item["id"])
    metadata = {
        "description": "回" * 1024,
        "skillName": "s" * 64,
        "license": "L" * 1024,
        "compatibility": "C" * 500,
    }
    placements = {"page": False, "chat": True, "meeting": True}
    (item,) = custom(request(owner, "skill", **data, options={**metadata, **placements}))
    assert item["prompt"] == original["prompt"] and item["options"] == {**metadata, **placements}
    legacy = dict(data, prompt="旧版编辑器保存的新指令")
    (item,) = custom(request(owner, "skill", **legacy, options=placements))
    assert item["options"] == {**metadata, **placements} and item["prompt"] == legacy["prompt"]
    (item,) = custom(request(owner, "skill", **legacy, options={"skillName": "a"}))
    assert item["options"]["skillName"] == "a" and item["options"]["meeting"]
    (item,) = custom(request(owner, "skill", **legacy, options={key: "" for key in metadata}))
    assert item["options"] == placements
    assert not custom(request(owner, "delete-skill", id=item["id"]))


def test_legacy_shared_row_works_without_migration_or_metadata(models):
    app, owner, site, _ = models
    writer = add(app, owner, "legacy")
    author = post(writer, "me")["user"]["id"]
    audience = [post(owner, "me")["user"]["id"]]
    placement = {"page": False, "chat": True, "meeting": True}
    with site.db(True) as db:
        db.execute(
            "INSERT INTO skills VALUES(?,?,?,?,?,?)",
            (
                "old-entry",
                author,
                "旧格式",
                "按时间排列",
                json.dumps(dict(placement, members=audience)),
                1,
            ),
        )
    (row,) = custom(request(owner, "settings"))
    assert row["options"] == placement and row["members"] == []
    request(owner, "generate", skill=row["id"], selected="示例", stream=False)
    assert "按时间排列" in model_requests(site)[-1].decode()
    (saved,) = custom(
        request(
            writer,
            "skill",
            id=row["id"],
            name=row["name"],
            prompt=row["prompt"],
            options={"description": "整理事件"},
            members=audience,
        )
    )
    assert saved["options"] == dict(placement, description="整理事件") and saved["members"] == audience
    request(writer, "delete-skill", id=row["id"])
    request(owner, "generate", 403, skill=row["id"], selected="已删除")
    assert len(model_requests(site)) == 1


def test_invalid_metadata_and_nontext_capabilities_do_not_replace_a_skill(server):
    _, owner, _ = server
    data = {"name": "原技能", "prompt": "原文"}
    (original,) = custom(request(owner, "skill", **data))
    edit = dict(data, id=original["id"], prompt="不应保存")
    for value in [
        "-one",
        "one-",
        "one--two",
        "Upper",
        "é",
        "一",
        "two words",
        "a_b",
        "a\n",
        "a" * 65,
        7,
    ]:
        request(owner, "skill", 422, **edit, options={"skillName": value})
    for invalid in [
        {"description": "字" * 1025},
        {"description": ["非文本"]},
        {"license": "L" * 1025},
        {"compatibility": "C" * 501},
        {"license": {}},
        {"compatibility": "bad\x00value"},
        {"scripts": ["sample.py"]},
        {"allowed-tools": "Read"},
        {"allowedTools": ["Read"]},
        {"path": "/fixture/skill"},
        {"page": "false"},
        {"members": []},
    ]:
        request(owner, "skill", 422, **edit, options=invalid)
    request(owner, "skill", 422, **edit, scripts=["sample.py"])
    request(owner, "generate", 422, skill={"id": original["id"]}, selected="示例")
    assert custom(request(owner, "settings")) == [original]


def test_a_shared_skill_exposes_only_text_and_uses_the_runners_model(models):
    app, owner, site, _ = models
    author, data = shared(app, owner)
    outsider = add(app, owner, "unrelated")
    authorized = data["members"][0]
    opts = {
        "description": "仅供技能库检索的简述",
        "skillName": "sample-summary",
        "license": "docs/NOTICE",
        "compatibility": "/fixture/local-only",
    }
    (saved,) = custom(
        request(author, "skill", **dict(data, members=[authorized, authorized]), options=opts)
    )
    assert saved["members"] == [authorized]
    (item,) = custom(request(owner, "settings"))
    assert (
        not item["owner"]
        and item["members"] == []
        and item["options"]["description"] == opts["description"]
    )
    assert item["prompt"] == data["prompt"] and item["author"] == "writer"
    assert not custom(request(outsider, "settings"))
    request(outsider, "generate", 403, skill=item["id"], selected="不能调用")
    request(owner, "skill", 403, **dict(data, prompt="不可改作者的内容"))
    request(owner, "delete-skill", 403, id=item["id"])
    request(owner, "generate", 403, skill=opts["skillName"], selected="不能用标识代替授权")
    page = post(author, "sync")["doc"]["home"]
    request(owner, "generate", 403, skill=item["id"], selected="未分享的来源", pages=[page])
    assert not model_requests(site)
    result = request(owner, "generate", skill=item["id"], selected="正文", stream=False)
    assert "finished" in result[-1]
    body = model_requests(site)[-1].decode()
    assert data["prompt"] in body and all(value not in body for value in opts.values())
    assert request(owner, "settings")["usage"] == 1 and request(author, "settings")["usage"] == 0
    request(author, "skill", **dict(data, members=[]))
    assert not custom(request(owner, "settings"))
    request(owner, "generate", 403, skill=item["id"], selected="已撤回")
    assert len(model_requests(site)) == 1


def test_author_and_recipient_must_still_be_active_members(models):
    app, owner, site, _ = models
    author, data = shared(app, owner)
    writer = post(author, "me")["user"]["id"]
    post(owner, "role", user=writer, kind="guest")
    assert not custom(request(owner, "settings"))
    request(owner, "generate", 403, skill=data["id"], selected="不可调用")
    request(author, "skill", 403, **data)
    request(owner, "skill", 403, name="不可分享", prompt="示例", members=[writer])
    assert custom(request(author, "settings"))[0]["owner"]
    post(owner, "role", user=writer, kind="member")
    entries = custom(request(owner, "skill", name="个人内容", prompt="示例", members=[writer]))
    personal = next(entry for entry in entries if entry["owner"])
    assert any(i["id"] == personal["id"] for i in custom(request(author, "settings")))
    post(owner, "role", user=writer, kind="guest")
    assert all(i["id"] != personal["id"] for i in custom(request(author, "settings")))
    request(author, "generate", 403, skill=personal["id"], selected="不可调用")
    post(owner, "role", user=writer, kind="member")
    post(owner, "disable", user=writer, disabled=True)
    request(owner, "generate", 403, skill=data["id"], selected="已停用")
    assert not model_requests(site)


def test_public_link_never_serves_ai_skill_settings_or_actions(server):
    app, owner, _ = server
    pid = post(owner, "sync")["doc"]["home"]
    visitor, prefix, _ = public(app, owner, pid)
    for command in ("settings", "skill", "skill-import", "skill-export", "generate"):
        assert visitor.post(prefix + "/api/ai", json={"action": command}).status_code == 404


def test_shared_instruction_is_not_a_write_approval(models):
    app, owner, site, _ = models
    _, data = shared(app, owner)
    before = post(owner, "sync")
    result = request(
        owner, "generate", mode="agent", skill=data["id"], prompt="新建工作计划", approval="review"
    )
    card = result[-1]["finished"]["plan"]
    assert card["operations"] and card["reviewReason"] and not card.get("automatic")
    assert post(owner, "sync")["rev"] == before["rev"]
    assert data["prompt"] in model_requests(site)[0].decode()
    request(owner, "discard", id=card["id"])


def test_revocation_before_model_reservation_uses_no_quota(models):
    app, owner, site, _ = models
    if hasattr(site, "test_model_requests"):
        pytest.skip("Uses an in-process model-slot hook")
    author, data = shared(app, owner)

    @asynccontextmanager
    async def wait_for_slot():
        await asyncio.to_thread(request, author, "skill", **dict(data, members=[]))
        yield

    site.model_slots = wait_for_slot()
    result = request(owner, "generate", skill=data["id"], selected="排队中的选区")
    assert "error" in result[-1]
    assert not model_requests(site) and not request(owner, "settings")["usage"]


def test_edit_between_provider_calls_blocks_stale_instructions(models):
    app, owner, site, _ = models
    if hasattr(site, "test_model_requests"):
        pytest.skip("Uses an in-process provider fallback hook")
    author, data = shared(app, owner)
    calls = []

    @asynccontextmanager
    async def edit_after_send(method, url, headers, body):
        calls.append(url)
        try:
            yield httpcore.Response(404)
        finally:
            if len(calls) == 1:
                await asyncio.to_thread(request, author, "skill", **dict(data, prompt="新版指令"))

    site.mock = edit_after_send
    result = request(owner, "generate", skill=data["id"], selected="示例", remember=True)
    assert "技能已更新" in result[-1]["error"] and len(calls) == 1
    assert request(owner, "settings")["usage"] == 1 and not request(owner, "settings")["chats"]


def test_revoked_shared_instruction_cannot_save_a_late_reply(models, tmp_path):
    app, owner, site, _ = models
    author, data = shared(app, owner)
    checkpoint = getattr(site, "test_stream_checkpoint", tmp_path / "skill-stream")
    checkpoint.mkdir()
    site.mock.stream_checkpoint = checkpoint
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(
            request, owner, "generate", skill=data["id"], selected="示例", remember=True
        )
        try:
            deadline = time.monotonic() + 5
            while not model_requests(site) and time.monotonic() < deadline:
                time.sleep(0.01)
            assert len(model_requests(site)) == 1
            request(author, "skill", **dict(data, members=[]))
        finally:
            (checkpoint / "revoked").touch()
        result = pending.result(timeout=5)
    assert (checkpoint / "resumed").is_file() and "error" in result[-1]
    assert not request(owner, "settings")["chats"]
    assert request(owner, "settings")["usage"] == 1


def test_saved_skill_and_file_use_the_same_text_rules(server):
    _, owner, _ = server
    draft = {"name": "笔记整理", "prompt": "段落一\n\t段落二", "options": {"description": "说明\n第二行"}}
    (saved,) = custom(request(owner, "skill", **draft))
    for patch in [
        {"name": "跨\n行"},
        {"name": "跨\r行"},
        {"prompt": "控制\x01字符"},
        {"options": {"description": "不可见\x7f"}},
        {"options": {"license": "\x85"}},
        {"options": {"compatibility": "说明\x0b"}},
    ]:
        invalid = {**draft, **patch}
        request(owner, "skill", 422, **invalid)
        request(owner, "skill", 422, id=saved["id"], **invalid)
        request(owner, "skill-export", 422, skillFile=invalid)
    assert custom(request(owner, "settings")) == [saved]
    source = request(owner, "skill-export", skillFile={k: saved[k] for k in draft})
    result = request(owner, "skill-import", **source)
    assert result["name"] == draft["name"] and result["prompt"] == draft["prompt"]
    assert result["options"]["description"] == draft["options"]["description"]
