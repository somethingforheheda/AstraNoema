"""Proposal persistence, isolation and worker guard tests.

Complements ``tests/team/test_proposal_contract.py`` on the Rust loopback listener (``BOUNDLESS_TEST_AI=1 tests/rust_team_compat.py``).
"""

from __future__ import annotations

import contextlib
import copy
import json
import sqlite3

import httpx
import pytest
from conftest import ORIGIN, add, commit, connect, post, request
from test_proposal_contract import add_ai_member, generate_plan, make_inline_db, mcp_pat_tool, seed_blocks
from test_remote_mcp import Remote

import notebook_api as api
from team.access import Scope, account
from team.agents import Proposal
from team.core import now, uid
from team.worker import Presence


def _seed_plan(site, user_id, pid, markdown, *, whole, drop=(), with_chat=False):
    with site.db(True) as db:
        scope = Scope(db, account(db, user_id))
        plan = Proposal(scope, [pid], [], True, whole=whole)
        plan.prepare("append_markdown", {"page_id": pid, "markdown": markdown})
        draft = plan.draft_change(scope)
        stamp = now()
        card = dict(plan.card(draft), id=uid(), expires=stamp + 1800000)
        db.execute("INSERT INTO plans VALUES(?,?,?,?)", (card["id"], user_id, stamp, site.seal(draft)))
        if drop:
            raw = site.open(db.execute("SELECT data FROM plans WHERE id=?", (card["id"],)).fetchone()[0])
            for key in drop:
                raw.pop(key, None)
            db.execute("UPDATE plans SET data=? WHERE id=?", (site.seal(raw), card["id"]))
        chat_id = uid() if with_chat else None
        if chat_id:
            turns = [
                {"role": "user", "text": "追加内容"},
                {"role": "assistant", "text": "已生成预览", "mode": "agent", "sources": [pid], "plan": card},
            ]
            sealed = site.seal(turns)
            db.execute("INSERT INTO chats VALUES(?,?,?,0,?,?)", (chat_id, user_id, "历史提案", sealed, now()))
            db.execute("INSERT INTO plan_chat VALUES(?,?,?)", (card["id"], user_id, chat_id))
    return card, chat_id


def _post_with_cookies(app, owner, payload, cookies):
    headers = [("Origin", ORIGIN), ("X-Boundless", "1"), ("Content-Type", "application/json")]
    headers.extend(("Cookie", item) for item in cookies)
    body = json.dumps(payload).encode()
    if isinstance(owner, httpx.Client) and hasattr(owner, "port"):
        url = f"http://127.0.0.1:{owner.port}/api/ai"
        return httpx.post(url, headers=[("Host", "testserver"), *headers], content=body, trust_env=False)
    with connect(app) as client:
        return client.post("/api/ai", headers=headers, content=body)


@pytest.mark.parametrize("kind", ["member_child", "guest_child", "member_record"])
def test_isolated_child_and_record_handoff(models, kind):
    app, owner, _, _ = models
    home, state = seed_blocks(owner)
    child = api.make_page("独立共享子页", home, markdown="子页初始行")
    home_page = copy.deepcopy(state["doc"]["pages"][home])
    home_page["blocks"].append(api.make_block("page", page=child["id"]))
    commit(owner, state, {home: home_page, child["id"]: child})
    did, (record_id,) = make_inline_db(owner, home, title="私有数据库", row_titles=("独立共享记录",))

    target, is_guest = (record_id if kind == "member_record" else child["id"]), kind == "guest_child"
    role = 4 if is_guest else 2
    peer, peer_id = add_ai_member(
        app, owner, f"iso_{kind}", kind="guest" if is_guest else "member", page=target if is_guest else "", role=role
    )
    if not is_guest:
        post(owner, "grant", page=target, target=peer_id, role=4)

    peer_doc = post(peer, "sync")["doc"]
    assert target in peer_doc["pages"] and home not in peer_doc["pages"] and did not in peer_doc["dbs"]

    plan = generate_plan(peer, pages=[target], wholePage=target, prompt="页尾追加一段", remember=True)["plan"]
    assert request(peer, "approve", id=plan["id"], shared=True)["rev"] > 0

    owner_page = post(owner, "sync")["doc"]["pages"][target]
    assert owner_page["blocks"][-1]["html"] == "追加的内容" and owner_page["parent"] == home
    assert kind != "member_record" or owner_page["db"] == did

    request(peer, "undo", id=plan["id"])
    restored = post(owner, "sync")["doc"]["pages"][target]
    assert all(b["html"] != "追加的内容" for b in restored["blocks"]) and restored["parent"] == home
    assert kind != "member_record" or restored["db"] == did


def test_guest_remember_page_rejected(models):
    app, owner, _, _ = models
    home, state = seed_blocks(owner)
    guest_page = api.make_page("访客协作页", home, markdown="访客初始行")
    commit(owner, state, {guest_page["id"]: guest_page})
    gpid = guest_page["id"]
    guest, _ = add_ai_member(app, owner, "guest_editor", kind="guest", page=gpid, role=4)
    before = post(owner, "sync")

    plan = generate_plan(guest, pages=[gpid], wholePage=gpid, prompt="在页尾追加一段", remember=True)["plan"]
    assert not plan.get("rememberPage")
    request(guest, "approve", 403, id=plan["id"], shared=True, rememberPage=True)
    assert post(owner, "sync")["rev"] == before["rev"]

    ack = request(guest, "approve", id=plan["id"], shared=True)
    assert ack["rev"] > before["rev"] and ack["rememberPage"] is None
    assert post(owner, "sync")["doc"]["pages"][gpid]["blocks"][-1]["html"] == "追加的内容"


def test_split_cookie_headers_preserve_propose_auth(models):
    app, owner, _, _ = models
    pid, _ = seed_blocks(owner)
    name, value = next(iter(owner.cookies.items()))
    split = ["unrelated_pref=1", f"{name}={value}"]
    gen = dict(action="generate", mode="agent", pages=[pid], wholePage=pid, prompt="追加一段", remember=True)

    assert _post_with_cookies(app, owner, gen, ["unrelated_pref=1"]).status_code == 401
    resp = _post_with_cookies(app, owner, gen, split)
    assert resp.status_code == 200, resp.text
    plan_id = [json.loads(line) for line in resp.text.splitlines() if line.strip()][-1]["finished"]["plan"]["id"]

    approved = _post_with_cookies(app, owner, {"action": "approve", "id": plan_id}, split)
    assert approved.status_code == 200 and approved.json()["rev"] > 0
    assert post(owner, "sync")["doc"]["pages"][pid]["blocks"][-1]["html"] == "追加的内容"


def test_legacy_plans_without_whole_or_audience(models):
    app, owner, site, _ = models
    pid, _ = seed_blocks(owner)
    user_id = post(owner, "me")["user"]["id"]

    # Legacy plan omitting "whole" keeps rememberPage compatibility.
    legacy_card, legacy_chat = _seed_plan(
        site, user_id, pid, "旧版记住授权", whole=pid, drop=("whole", "agent_binding", "removed"), with_chat=True
    )
    assert request(owner, "approve", id=legacy_card["id"], rememberPage=True)["rememberPage"] == pid
    assert request(owner, "chat", id=legacy_chat)["pageConsent"] == {pid: "private"}

    # Modern plan with explicit whole=None rejects rememberPage=True (409) while allowing plain approve.
    modern_card, _ = _seed_plan(site, user_id, pid, "现代无整页上下文", whole=None, with_chat=True)
    with site.db() as db:
        stored = site.open(db.execute("SELECT data FROM plans WHERE id=?", (modern_card["id"],)).fetchone()[0])
        assert "whole" in stored and stored["whole"] is None
    before_modern = post(owner, "sync")["rev"]
    request(owner, "approve", 409, id=modern_card["id"], rememberPage=True)
    assert post(owner, "sync")["rev"] == before_modern
    assert request(owner, "approve", id=modern_card["id"])["rememberPage"] is None

    # Private legacy plans missing "audience" approve cleanly with shared=False or True.
    for shared, text in ((False, "缺audience私密默认"), (True, "缺audience私密显式")):
        card, _ = _seed_plan(site, user_id, pid, text, whole=pid, drop=("audience", "agent_binding", "removed"))
        assert request(owner, "approve", id=card["id"], **({"shared": True} if shared else {}))["rev"] > 0
        assert post(owner, "sync")["doc"]["pages"][pid]["blocks"][-1]["html"] == text

    # Shared page plan missing "audience" fails closed even at the current access epoch.
    peer = add(app, owner, "aud_reader")
    post(owner, "grant", page=pid, target=post(peer, "me")["user"]["id"], role=1)
    shared_card, _ = _seed_plan(site, user_id, pid, "缺audience已共享", whole=pid, drop=("audience",))
    before_shared = post(owner, "sync")["rev"]
    err = request(owner, "approve", 409, id=shared_card["id"], shared=True)
    assert "共享范围" in err["error"] and post(owner, "sync")["rev"] == before_shared


@pytest.mark.parametrize("transport", ["pat", "oauth"])
def test_mcp_records_rejected_by_ai_actions(models, transport):
    app, owner, _, _ = models
    pid, _ = seed_blocks(owner)
    if transport == "pat":
        caller = mcp_pat_tool(app, owner, rights=("read", "update"), pages=[pid], approval="ask")
    else:
        caller = Remote(app, owner, {"rights": ["read", "update"], "pages": [pid], "approval": "ask"}).tool
    key = caller("append_markdown", page_id=pid, markdown="MCP待审隔离段")["approvalId"]
    before = post(owner, "sync")

    for action, extra in (("approve", {}), ("approve", {"shared": True}), ("discard", {}), ("undo", {})):
        request(owner, action, 409, id=key, **extra)
    assert post(owner, "sync")["rev"] == before["rev"]
    assert next(a for a in post(owner, "mcp-connections")["activity"] if a["id"] == key)["status"] == "pending"

    assert post(owner, "mcp-review", id=key, decision="approve")["status"] == "applied"
    applied = post(owner, "sync")
    block = applied["doc"]["pages"][pid]["blocks"][-1]
    assert block["html"] == "MCP待审隔离段"

    request(owner, "undo", 409, id=key)
    rev = applied["versions"]["pages"][pid]
    request(owner, "remove-saved-line", 409, id=key, page=pid, revision=rev, block=block["id"], confirmed=True)
    assert post(owner, "sync")["rev"] == applied["rev"]
    assert post(owner, "mcp-review", id=key, decision="undo")["status"] == "undone"
    assert all(b["id"] != block["id"] for b in post(owner, "sync")["doc"]["pages"][pid]["blocks"])


def test_ai_proposals_and_receipts_rejected_by_mcp_review(models):
    _, owner, _, _ = models
    pid, before = seed_blocks(owner)

    def assert_mcp_rejects(key, expected_rev):
        for decision in ("approve", "reject", "undo"):
            post(owner, "mcp-review", 404, id=key, decision=decision)
        assert post(owner, "sync")["rev"] == expected_rev

    ask = generate_plan(owner, pages=[pid], wholePage=pid, approval="ask", prompt="追加一段", remember=True)
    ask_id = ask["plan"]["id"]
    assert_mcp_rejects(ask_id, before["rev"])
    request(owner, "approve", id=ask_id)
    after_apply = post(owner, "sync")
    assert after_apply["doc"]["pages"][pid]["blocks"][-1]["html"] == "追加的内容"
    assert_mcp_rejects(ask_id, after_apply["rev"])
    request(owner, "undo", id=ask_id)
    assert post(owner, "sync")["doc"]["pages"][pid]["blocks"] == before["doc"]["pages"][pid]["blocks"]

    run_id = "revIso" + uid()[:8]
    auto = generate_plan(owner, approval="review", runId=run_id, prompt="新建一页验证", remember=True)["plan"]
    assert auto["automatic"] is True
    created_pid = auto["targets"][0]["id"]
    assert_mcp_rejects(auto["id"], post(owner, "sync")["rev"])
    request(owner, "undo", id=auto["id"])
    assert post(owner, "sync")["doc"]["pages"][created_pid].get("trash")
    assert request(owner, "review-result", runId=run_id)["response"]["plan"]["status"] == "已撤销"


def test_task_receipt_guard_and_agent_save_idempotency(models, tmp_path):
    _, owner, site, provider = models
    pid, _ = seed_blocks(owner)
    owner_id = post(owner, "me")["user"]["id"]
    seed_rows = [(owner_id, "ai:keep", "fp", "{}"), (owner_id, "tool:keep", "fp", "{}")]
    with site.db(True) as db:
        db.executemany("INSERT INTO receipts VALUES (?,?,?,?)", seed_rows)

    for trigger, req_id in (("schedule", "req_schedule_1"), ("change", "req_change_1")):
        payload = dict(
            name=f"自动代理-{trigger}", instruction="整理当前页面", trigger=trigger, interval=1440,
            next=now() + 3_600_000, enabled=True, pages=[pid], provider=provider, model="quill", requestId=req_id,
        )
        first, replay = request(owner, "agent-save", **payload), request(owner, "agent-save", **payload)
        assert first["id"] and replay["id"] == first["id"]
        assert sum(a["id"] == first["id"] for a in replay["agents"]) == 1
        request(owner, "agent-save", 409, **{**payload, "name": "参数冲突任务"})

    with site.db() as db:
        keys = {r[0] for r in db.execute("SELECT request FROM receipts WHERE uid=?", (owner_id,))}
        assert {"ai:keep", "tool:keep", "agent-save:req_schedule_1", "agent-save:req_change_1"} <= keys

    # Presence.restrict_writes denies receipts writes outside task_receipts(), including trigger writes.
    db_path = tmp_path / "worker_guard.sqlite3"
    with contextlib.closing(sqlite3.connect(db_path, isolation_level=None)) as seed:
        seed.executescript(
            "CREATE TABLE receipts (uid TEXT, request TEXT, fingerprint TEXT, result TEXT, PRIMARY KEY(uid,request));"
            "CREATE TABLE pages (id TEXT PRIMARY KEY); CREATE TABLE plans (id TEXT PRIMARY KEY);"
            "CREATE TABLE tmp (id TEXT); INSERT INTO tmp VALUES ('s0');"
            "INSERT INTO receipts VALUES ('u1','ai:keep','fp','{}'),('u1','tool:keep','fp','{}');"
        )
    presence = Presence(None, None)
    with contextlib.closing(sqlite3.connect(db_path, isolation_level=None)) as db:
        def assert_denied(sql, params=()):
            with pytest.raises(sqlite3.DatabaseError):
                db.execute(sql, params)

        Presence.restrict_writes(db)
        db.execute("BEGIN IMMEDIATE")
        for trg in (
            "CREATE TEMP TRIGGER t_i AFTER INSERT ON tmp BEGIN INSERT INTO receipts VALUES('u1','ai:t','f','{}'); END",
            "CREATE TEMP TRIGGER t_u AFTER DELETE ON tmp BEGIN UPDATE receipts SET result='x' WHERE uid='u1'; END",
        ):
            db.execute(trg)
        for req in ("agent-save:denied", "schedule:denied", "ai:forged", "tool:forged"):
            assert_denied("INSERT INTO receipts VALUES (?,?,?,?)", ("u1", req, "fp", "{}"))
        for sql in (
            "UPDATE receipts SET result='{}' WHERE uid='u1'",
            "DELETE FROM receipts WHERE uid='u1' AND request='ai:keep'",
            "INSERT INTO tmp VALUES ('t1')", "INSERT INTO pages VALUES ('p1')", "INSERT INTO plans VALUES ('pl1')",
        ):
            assert_denied(sql)

        with presence.task_receipts(db):
            db.execute("INSERT INTO receipts VALUES (?,?,?,?)", ("u1", "agent-save:ok1", "fp", "{}"))
            db.execute("INSERT INTO receipts VALUES (?,?,?,?)", ("u1", "schedule:ok2", "fp", "{}"))
            db.execute("DELETE FROM receipts WHERE uid=? AND request=?", ("u1", "schedule:ok2"))
            for sql in (
                "UPDATE receipts SET result='{}' WHERE uid='u1'", "DELETE FROM tmp",
                "INSERT INTO pages VALUES ('p1')", "INSERT INTO plans VALUES ('pl1')",
            ):
                assert_denied(sql)

        assert_denied("INSERT INTO receipts VALUES (?,?,?,?)", ("u1", "agent-save:after", "fp", "{}"))
        with pytest.raises(RuntimeError), presence.task_receipts(db):
            raise RuntimeError("abort")
        assert_denied("DELETE FROM receipts WHERE uid=? AND request=?", ("u1", "agent-save:ok1"))
        db.commit()
        saved = {r[0] for r in db.execute("SELECT request FROM receipts WHERE uid='u1'")}
        assert saved == {"ai:keep", "tool:keep", "agent-save:ok1"}
