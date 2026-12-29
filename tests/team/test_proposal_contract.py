"""Black-box contract tests for AI proposal lifecycle, concurrency, locks, undo, and atomicity.

Uses only public HTTP/WebSocket interfaces and the built-in local lab fake provider
(no ASGI monkeypatching or internal mock replacement), so every test executes
identically under Python ASGI pytest and the Rust loopback wire adapter
(`tests/rust_team_compat.py` with `BOUNDLESS_TEST_AI=1`).

Existing coverage referenced (not duplicated here):
- Repeat approval / undo basics:
  `tests/team/test_ai.py::test_agent_plan`,
  `tests/team/test_ai.py::test_chat_review_defaults_private_undo_and_replay`,
  `tests/team/test_ai.py::test_plan_undo`,
  `tests/team/test_tool_policy.py::test_approval_bound_to_account_scope_and_undo`.
- Shared-agent / MCP narrowing before approval:
  `tests/team/test_shared_agents.py::test_member_write_rechecks_approval_and_tracks_outcome`,
  `tests/team/test_tool_policy.py::test_revocation_narrowing_and_batch_escape`,
  `tests/team/test_remote_mcp.py::test_authorize_restrict_and_undo_via_browser_only`.
- Same-user title conflict on undo / preview-only before approval:
  `tests/team/test_ai.py::test_plan_undo_cannot_overwrite_a_later_edit`,
  `tests/team/test_ai.py::test_dashboard_stream_is_a_preview_until_accepted`,
  `tests/team/test_ai.py::test_select_independent_records_and_confirm_audience`,
  `tests/team/rust_wire.py::test_worker_sees_live_edits_and_notifies_on_commit`.
"""

from __future__ import annotations

import contextlib
import copy
import json
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest
from conftest import ORIGIN, PW, add, commit, connect, post, request
from starlette.testclient import TestClient

import notebook_api as api


def seed_blocks(client, texts=("第一段原文", "第二段原文", "第三段原文")):
    """Prepare a deterministic multi-block home page and return (page_id, snapshot)."""
    state = post(client, "sync")
    pid = state["doc"]["home"]
    page = state["doc"]["pages"][pid]
    page["blocks"] = [api.make_block("text", text) for text in texts]
    commit(client, state, {pid: page})
    return pid, post(client, "sync")


@contextlib.contextmanager
def login_tab(app, username="owner", password=PW):
    """Open an independent authenticated session (simulating a second browser tab)."""
    with connect(app) as tab:
        post(tab, "login", username=username, password=password)
        yield tab


def add_ai_member(app, owner, username, *, kind="member", page="", role=2):
    """Create a member or guest with a local fake AI provider configured."""
    peer = add(app, owner, username, kind=kind, page=page, role=role)
    request(
        peer,
        "provider",
        name=f"{username}-fake",
        base="https://provider.example/v1",
        secret="demo-writing",
        models=["quill"],
        defaults={"chat": {"model": "quill"}, "agent": {"model": "quill"}},
    )
    uid = post(peer, "me")["user"]["id"]
    return peer, uid


def generate_plan(client, **payload):
    """Run an agent generation and assert it returns a finished response with a plan card."""
    packets = request(client, "generate", mode="agent", **payload)
    assert "finished" in packets[-1], packets
    finished = packets[-1]["finished"]
    assert finished.get("plan"), finished
    return finished


def wait_presence(ws, block_id, attempts=12):
    """Drain WebSocket frames until presence reflects the requested block focus."""
    for _ in range(attempts):
        frame = ws.receive_json()
        if any(p.get("block") == block_id for p in frame.get("presence", [])):
            return frame
    raise AssertionError(f"Expected live presence on block {block_id}")


def run_barrier(fn_a, fn_b):
    """Execute two callables simultaneously across two threads using a barrier."""
    barrier = threading.Barrier(2)

    def wrap(fn):
        barrier.wait(timeout=10)
        return fn()

    with ThreadPoolExecutor(max_workers=2) as pool:
        fa = pool.submit(wrap, fn_a)
        fb = pool.submit(wrap, fn_b)
        return fa.result(timeout=30), fb.result(timeout=30)


def raw_ai(client, action, **data):
    """Post to /api/ai without asserting status; return (status_code, parsed_body)."""
    r = client.post("/api/ai", json={"action": action, **data})
    if "ndjson" in r.headers.get("Content-Type", ""):
        body = [json.loads(line) for line in r.text.splitlines() if line.strip()]
    else:
        body = r.json()
    return r.status_code, body


def raw_team(client, action, **data):
    """Post to /api/team without asserting status; return (status_code, parsed_body)."""
    r = client.post("/api/team", json={"action": action, **data})
    return r.status_code, r.json()


def make_inline_db(client, pid, title="测试清单", row_titles=("已有记录甲",)):
    """Create an inline database with initial records on pid and return (db_id, record_ids)."""
    state = post(client, "sync")
    doc = state["doc"]
    created = api.write_note(doc, "create_database", {"page_id": pid, "title": title}, None)
    did = created["database_id"]
    rows = [
        api.write_note(doc, "create_record", {"database_id": did, "title": name}, None)["id"]
        for name in row_titles
    ]
    commit(client, state, doc["pages"], doc["dbs"])
    return did, rows


def mcp_pat_tool(app, browser, rights=("read", "create", "update", "delete"), **scope):
    """Create a scoped personal-access-token tool caller for /api/v1/tools/<name>."""
    key = post(browser, "api-create", name="Blackbox MCP", grant=dict(rights=list(rights), **scope))
    client = TestClient(app, headers={"X-Boundless": "1", "Authorization": "Bearer " + key["token"]})

    def call(name, status=200, **args):
        r = client.post("/api/v1/tools/" + name, json=args)
        assert r.status_code == status, (name, r.status_code, r.text[:400])
        return r.json()

    call.id = key["connection"]
    call.client = client
    return call


# =============================================================================
# 1. Same-account repeat confirmation of the same AI proposal
# =============================================================================


def test_repeat_approve_in_place_and_cross_session_stays_stable(models):
    app, owner, _, _ = models
    pid, before = seed_blocks(owner)
    peer = add(app, owner, "other_editor")
    peer_id = post(peer, "me")["user"]["id"]
    post(owner, "grant", page=pid, target=peer_id, role=4)
    before = post(owner, "sync")

    finished = generate_plan(owner, pages=[pid], prompt="追加一段文字", remember=True)
    plan_id = finished["plan"]["id"]
    chat_id = finished["chat"]

    # Another collaborator on the same shared page cannot approve or discard owner's plan.
    request(peer, "approve", 409, id=plan_id, shared=True)
    request(peer, "discard", 409, id=plan_id)
    assert post(owner, "sync")["rev"] == before["rev"]

    request(owner, "approve", id=plan_id, shared=True)
    after_first = post(owner, "sync")
    blocks_after = after_first["doc"]["pages"][pid]["blocks"]
    assert after_first["rev"] == before["rev"] + 1
    assert len(blocks_after) == len(before["doc"]["pages"][pid]["blocks"]) + 1
    assert sum(b.get("html") == "追加的内容" for b in blocks_after) == 1

    # Serial replay from the same session, from a second session of the same account,
    # and discard-after-approve must all be deterministically rejected with zero mutations.
    request(owner, "approve", 409, id=plan_id, shared=True)
    with login_tab(app, "owner") as tab2:
        request(tab2, "approve", 409, id=plan_id, shared=True)
        request(tab2, "discard", 409, id=plan_id)
    request(peer, "undo", 409, id=plan_id)

    after_replay = post(owner, "sync")
    assert after_replay["rev"] == after_first["rev"]
    assert after_replay["doc"] == after_first["doc"]
    assert after_replay["versions"] == after_first["versions"]
    assert request(owner, "chat", id=chat_id)["messages"][-1]["plan"]["status"] == "已执行"

    # Rejected replays must not impair a subsequent legitimate undo, and an undone
    # proposal must never be re-applicable.
    request(owner, "undo", id=plan_id)
    restored = post(owner, "sync")
    assert restored["doc"]["pages"][pid]["blocks"] == before["doc"]["pages"][pid]["blocks"]
    assert request(owner, "chat", id=chat_id)["messages"][-1]["plan"]["status"] == "已撤销"
    request(owner, "approve", 409, id=plan_id, shared=True)
    assert post(owner, "sync")["rev"] == restored["rev"]


def test_repeat_approve_after_discard_and_multi_op_replay(models):
    app, owner, _, _ = models
    pid, before = seed_blocks(owner)

    # Case A: Discard a 5-op plan, then replay approve and discard -> zero writes.
    first = generate_plan(owner, pages=[pid], prompt="在当前页面创建问题跟踪数据库和看板", remember=True)
    first_id = first["plan"]["id"]
    request(owner, "discard", id=first_id)
    assert request(owner, "chat", id=first["chat"])["messages"][-1]["plan"]["status"] == "已放弃"
    request(owner, "approve", 409, id=first_id)
    request(owner, "discard", 409, id=first_id)
    still_clean = post(owner, "sync")
    assert still_clean["rev"] == before["rev"]
    assert still_clean["doc"] == before["doc"]

    # Case B: Approve a 5-op plan once, then replay from both sessions -> no duplicate DB/records.
    second = generate_plan(owner, pages=[pid], prompt="在当前页面创建问题跟踪数据库和看板", remember=True)
    second_id = second["plan"]["id"]
    assert len(second["plan"]["operations"]) == 5
    request(owner, "approve", id=second_id)
    applied = post(owner, "sync")
    assert len(applied["doc"]["dbs"]) == 1
    assert len(applied["doc"]["pages"]) == len(before["doc"]["pages"]) + 3

    request(owner, "approve", 409, id=second_id)
    with login_tab(app, "owner") as tab2:
        request(tab2, "approve", 409, id=second_id)

    after_replay = post(owner, "sync")
    assert after_replay["rev"] == applied["rev"]
    assert after_replay["doc"] == applied["doc"]
    assert len(after_replay["doc"]["dbs"]) == 1
    assert len(after_replay["doc"]["pages"]) == len(before["doc"]["pages"]) + 3


# =============================================================================
# 2. Two-tab races (same account, two independent sessions, barrier-synced)
# =============================================================================


@pytest.mark.parametrize("kind", ["append", "multi_op"])
def test_two_tabs_concurrent_approve_same_plan_applies_once(models, kind):
    app, owner, _, _ = models
    pid, before = seed_blocks(owner)
    prompt = "追加一段文字" if kind == "append" else "在当前页面创建问题跟踪数据库和看板"
    finished = generate_plan(owner, pages=[pid], prompt=prompt, remember=True)
    plan_id = finished["plan"]["id"]
    chat_id = finished["chat"]

    with login_tab(app, "owner") as tab_b:
        (code_a, body_a), (code_b, body_b) = run_barrier(
            lambda: raw_ai(owner, "approve", id=plan_id),
            lambda: raw_ai(tab_b, "approve", id=plan_id),
        )

    assert sorted((code_a, code_b)) == [200, 409], ((code_a, body_a), (code_b, body_b))
    after = post(owner, "sync")
    assert after["rev"] == before["rev"] + 1
    if kind == "append":
        blocks = after["doc"]["pages"][pid]["blocks"]
        assert len(blocks) == len(before["doc"]["pages"][pid]["blocks"]) + 1
        assert sum(b.get("html") == "追加的内容" for b in blocks) == 1
    else:
        assert len(after["doc"]["dbs"]) == 1
        assert len(after["doc"]["pages"]) == len(before["doc"]["pages"]) + 3
    assert request(owner, "chat", id=chat_id)["messages"][-1]["plan"]["status"] == "已执行"

    # Undo cleanly reverts the single committed write.
    request(owner, "undo", id=plan_id)
    undone = post(owner, "sync")
    assert undone["doc"]["pages"][pid] == before["doc"]["pages"][pid]


def test_two_tabs_concurrent_approve_vs_discard_is_atomic(models):
    app, owner, _, _ = models
    for idx in range(3):
        pid, before = seed_blocks(owner, texts=(f"基础段 {idx}", "保留段"))
        finished = generate_plan(
            owner,
            pages=[pid],
            wholePage=pid,
            prompt="把当前页面改成列表数据库",
            remember=True,
        )
        plan_id = finished["plan"]["id"]
        chat_id = finished["chat"]
        assert len(finished["plan"]["operations"]) == 3

        with login_tab(app, "owner") as tab_b:
            (approve_code, approve_body), (discard_code, discard_body) = run_barrier(
                lambda: raw_ai(owner, "approve", id=plan_id),
                lambda: raw_ai(tab_b, "discard", id=plan_id),
            )

        assert sorted((approve_code, discard_code)) == [200, 409], (
            (approve_code, approve_body),
            (discard_code, discard_body),
        )
        after = post(owner, "sync")
        plan_status = request(owner, "chat", id=chat_id)["messages"][-1]["plan"]["status"]
        if approve_code == 200:
            assert after["rev"] == before["rev"] + 1
            assert len(after["doc"]["dbs"]) == len(before["doc"]["dbs"]) + 1
            assert plan_status == "已执行"
            request(owner, "undo", id=plan_id)
        else:
            assert after["rev"] == before["rev"]
            assert after["doc"] == before["doc"]
            assert plan_status == "已放弃"


def test_two_tabs_concurrent_approve_vs_manual_page_edit(models):
    app, owner, _, _ = models
    pid, before = seed_blocks(owner)
    finished = generate_plan(owner, pages=[pid], prompt="给这个页面改名", remember=True)
    plan_id = finished["plan"]["id"]
    chat_id = finished["chat"]

    manual_page = copy.deepcopy(before["doc"]["pages"][pid])
    manual_page["title"] = "另一标签页手动改名"

    with login_tab(app, "owner") as tab_b:
        (approve_code, approve_body), (commit_code, commit_body) = run_barrier(
            lambda: raw_ai(owner, "approve", id=plan_id),
            lambda: raw_team(
                tab_b,
                "commit",
                delta={"pages": {pid: manual_page}},
                versions=before["versions"],
                since=before["rev"],
                access=before["access"],
            ),
        )

    assert sorted((approve_code, commit_code)) == [200, 409], (
        (approve_code, approve_body),
        (commit_code, commit_body),
    )
    after_a = post(owner, "sync")
    with login_tab(app, "owner") as tab_c:
        after_c = post(tab_c, "sync")
    assert after_a["rev"] == after_c["rev"] == before["rev"] + 1
    assert after_a["doc"] == after_c["doc"]

    plan_card = request(owner, "chat", id=chat_id)["messages"][-1]["plan"]
    if commit_code == 200:
        # Manual commit won first -> AI rename was rejected with 409 and never landed.
        assert after_a["doc"]["pages"][pid]["title"] == "另一标签页手动改名"
        assert plan_card.get("status") != "已执行"
    else:
        # AI approve won first -> stale conflicting manual title edit was rejected with 409.
        assert after_a["doc"]["pages"][pid]["title"] == "更新后的计划"
        assert plan_card["status"] == "已执行"


@pytest.mark.parametrize("intervene", ["revoke", "lock"])
def test_two_tabs_concurrent_approve_vs_owner_revoke_or_lock(models, intervene):
    app, owner, _, _ = models
    pid, _ = seed_blocks(owner)
    editor, editor_id = add_ai_member(app, owner, f"race_{intervene}")
    post(owner, "grant", page=pid, target=editor_id, role=4)
    before = post(owner, "sync")

    finished = generate_plan(editor, pages=[pid], prompt="追加一段文字", remember=True)
    plan_id = finished["plan"]["id"]

    if intervene == "revoke":
        owner_action = lambda: raw_team(owner, "grant", page=pid, target=editor_id, role=1)
    else:
        locked_page = copy.deepcopy(before["doc"]["pages"][pid])
        locked_page["locked"] = True
        owner_action = lambda: raw_team(
            owner,
            "commit",
            delta={"pages": {pid: locked_page}},
            versions=before["versions"],
            since=before["rev"],
            access=before["access"],
        )

    (approve_code, approve_body), (owner_code, owner_body) = run_barrier(
        lambda: raw_ai(editor, "approve", id=plan_id, shared=True),
        owner_action,
    )

    assert owner_code == 200, owner_body
    assert approve_code in (200, 409), approve_body
    after = post(owner, "sync")
    blocks = after["doc"]["pages"][pid]["blocks"]
    if approve_code == 409:
        assert all(b.get("html") != "追加的内容" for b in blocks)
    else:
        assert sum(b.get("html") == "追加的内容" for b in blocks) == 1
        # Once owner's revoke or lock took effect, editor can no longer undo.
        request(editor, "undo", 409, id=plan_id)
    if intervene == "lock":
        assert after["doc"]["pages"][pid]["locked"] is True
    else:
        assert post(editor, "sync")["roles"][pid] == 1


def test_two_tabs_concurrent_undo_applies_once(models):
    app, owner, _, _ = models
    pid, before = seed_blocks(owner)
    finished = generate_plan(owner, pages=[pid], prompt="追加一段文字", remember=True)
    plan_id = finished["plan"]["id"]
    chat_id = finished["chat"]
    request(owner, "approve", id=plan_id)
    applied = post(owner, "sync")

    with login_tab(app, "owner") as tab_b:
        (code_a, body_a), (code_b, body_b) = run_barrier(
            lambda: raw_ai(owner, "undo", id=plan_id),
            lambda: raw_ai(tab_b, "undo", id=plan_id),
        )

    assert sorted((code_a, code_b)) == [200, 409], ((code_a, body_a), (code_b, body_b))
    after = post(owner, "sync")
    assert after["rev"] == applied["rev"] + 1
    assert after["doc"]["pages"][pid]["blocks"] == before["doc"]["pages"][pid]["blocks"]
    assert request(owner, "chat", id=chat_id)["messages"][-1]["plan"]["status"] == "已撤销"


def test_two_tabs_concurrent_approve_different_selected_records(models):
    app, owner, _, _ = models
    pid, _ = seed_blocks(owner)
    did, existing_rows = make_inline_db(owner, pid, title="选题库", row_titles=("旧条目",))
    before = post(owner, "sync")
    before_seq = before["doc"]["dbs"][did]["seq"]

    finished = generate_plan(owner, dbs=[did], prompt="新增两条记录", remember=True)
    plan = finished["plan"]
    assert plan["independent"] and len(plan["operations"]) == 2
    rec_a = plan["operations"][0]["record"]
    rec_b = plan["operations"][1]["record"]

    with login_tab(app, "owner") as tab_b:
        (code_a, body_a), (code_b, body_b) = run_barrier(
            lambda: raw_ai(owner, "approve", id=plan["id"], selected=[rec_a]),
            lambda: raw_ai(tab_b, "approve", id=plan["id"], selected=[rec_b]),
        )

    assert sorted((code_a, code_b)) == [200, 409], ((code_a, body_a), (code_b, body_b))
    winner, loser = (rec_a, rec_b) if code_a == 200 else (rec_b, rec_a)
    after = post(owner, "sync")
    assert after["rev"] == before["rev"] + 1
    assert after["doc"]["dbs"][did]["order"] == [*existing_rows, winner]
    assert after["doc"]["dbs"][did]["seq"] == before_seq + 1
    assert winner in after["doc"]["pages"] and loser not in after["doc"]["pages"]


def test_two_tabs_concurrent_review_same_runid_applies_once(models):
    app, owner, _, _ = models
    pid, before = seed_blocks(owner)
    payload = dict(
        mode="agent",
        approval="review",
        pages=[pid],
        prompt="追加一段文字",
        remember=True,
        runId="raceSameRunId01",
    )

    with login_tab(app, "owner") as tab_b:
        (code_a, body_a), (code_b, body_b) = run_barrier(
            lambda: raw_ai(owner, "generate", **payload),
            lambda: raw_ai(tab_b, "generate", **payload),
        )

    def succeeded(code, body):
        return code == 200 and isinstance(body, list) and "finished" in body[-1]

    def rejected(code, body):
        return code == 409 or (code == 200 and isinstance(body, list) and "error" in body[-1])

    outcomes = [(code_a, body_a), (code_b, body_b)]
    assert sum(succeeded(c, b) for c, b in outcomes) == 1, outcomes
    assert sum(rejected(c, b) for c, b in outcomes) == 1, outcomes
    after = post(owner, "sync")
    assert after["rev"] == before["rev"] + 1
    blocks = after["doc"]["pages"][pid]["blocks"]
    assert sum(b.get("html") == "追加的内容" for b in blocks) == 1
    assert request(owner, "review-result", runId="raceSameRunId01")["applied"] is True


def test_two_tabs_concurrent_mcp_review_approve_applies_once(server):
    app, owner, _ = server
    pid, before = seed_blocks(owner)
    tool = mcp_pat_tool(app, owner, rights=("read", "update"), pages=[pid], approval="ask")
    queued = tool("append_markdown", page_id=pid, markdown="并发 MCP 追加")
    assert queued["pending"]
    key = queued["approvalId"]

    with login_tab(app, "owner") as tab_b:
        (code_a, body_a), (code_b, body_b) = run_barrier(
            lambda: raw_team(owner, "mcp-review", id=key, decision="approve"),
            lambda: raw_team(tab_b, "mcp-review", id=key, decision="approve"),
        )

    assert sorted((code_a, code_b)) == [200, 409], ((code_a, body_a), (code_b, body_b))
    after = post(owner, "sync")
    assert after["rev"] == before["rev"] + 1
    blocks = after["doc"]["pages"][pid]["blocks"]
    assert sum(b.get("html") == "并发 MCP 追加" for b in blocks) == 1


# =============================================================================
# 3. Permission revocation or page locking before confirmation
# =============================================================================


@pytest.mark.parametrize(
    "revocation,expected_status",
    [
        ("downgrade_viewer", 409),
        ("remove_grant", 409),
        ("ai_policy_deny", 409),
        ("space_downgrade", 409),
        ("disable_member", 401),
        ("readonly_prefs", 403),
    ],
)
def test_revoke_rights_before_approve_blocks_write_and_prevents_resurrection(
    models, revocation, expected_status
):
    app, owner, _, _ = models
    pid, _ = seed_blocks(owner)
    editor, editor_id = add_ai_member(app, owner, "collab_revoke")

    space_id = None
    if revocation == "space_downgrade":
        space_id = post(owner, "space", name="协作空间", visibility="private", role=4)["id"]
        post(owner, "membership", id=space_id, user=editor_id, role=4)
        post(owner, "move-space", page=pid, space=space_id)
    else:
        post(owner, "grant", page=pid, target=editor_id, role=4)

    before = post(owner, "sync")
    finished = generate_plan(editor, pages=[pid], prompt="追加一段文字", remember=True)
    plan_id = finished["plan"]["id"]

    if revocation == "downgrade_viewer":
        post(owner, "grant", page=pid, target=editor_id, role=1)
    elif revocation == "remove_grant":
        post(owner, "grant", page=pid, target=editor_id, role=0)
    elif revocation == "ai_policy_deny":
        post(owner, "ai-policy", page=pid, deny=True)
    elif revocation == "space_downgrade":
        post(owner, "membership", id=space_id, user=editor_id, role=1)
    elif revocation == "disable_member":
        post(owner, "disable", user=editor_id, disabled=True)
    elif revocation == "readonly_prefs":
        request(editor, "prefs", defaults={"approval": "readonly"})

    request(editor, "approve", expected_status, id=plan_id, shared=True)
    after = post(owner, "sync")
    assert after["rev"] == before["rev"]
    assert after["doc"] == before["doc"]

    # Even if write access is later re-granted, an epoch-invalidated proposal cannot be resurrected.
    if revocation in ("downgrade_viewer", "remove_grant"):
        post(owner, "grant", page=pid, target=editor_id, role=4)
        request(editor, "approve", 409, id=plan_id, shared=True)
        assert post(owner, "sync")["rev"] == before["rev"]


def test_lock_page_before_approve_blocks_collaborator_owner_db_and_mcp(models):
    app, owner, _, _ = models
    pid, _ = seed_blocks(owner)
    editor, editor_id = add_ai_member(app, owner, "collab_lock")
    post(owner, "grant", page=pid, target=editor_id, role=4)

    # Subcase A & B: Pending proposals for both Collaborator (role=4) and Owner (role=5 FULL)
    # must be rejected when target page is locked before confirmation.
    collab_plan = generate_plan(editor, pages=[pid], prompt="追加一段文字")["plan"]
    owner_plan = generate_plan(owner, pages=[pid], prompt="给这个页面改名")["plan"]

    # Also queue a pending MCP approval before locking.
    tool = mcp_pat_tool(app, owner, rights=("read", "update"), pages=[pid], approval="ask")
    mcp_pending = tool("append_markdown", page_id=pid, markdown="锁页前 MCP 追加")
    assert mcp_pending["pending"]

    snap = post(owner, "sync")
    locked_page = copy.deepcopy(snap["doc"]["pages"][pid])
    locked_page["locked"] = True
    commit(owner, snap, {pid: locked_page})
    locked_snap = post(owner, "sync")
    assert locked_snap["doc"]["pages"][pid]["locked"] is True

    request(editor, "approve", 409, id=collab_plan["id"], shared=True)
    request(owner, "approve", 409, id=owner_plan["id"], shared=True)
    post(owner, "mcp-review", 409, id=mcp_pending["approvalId"], decision="approve")

    after_blocked = post(owner, "sync")
    assert after_blocked["rev"] == locked_snap["rev"]
    assert after_blocked["doc"] == locked_snap["doc"]

    # Subcase C: Already-locked page refuses new AI write proposals even for the owner.
    locked_gen = request(owner, "generate", mode="agent", pages=[pid], prompt="追加一段文字")
    assert "error" in locked_gen[-1], locked_gen
    request(
        owner,
        "generate",
        403,
        mode="agent",
        pages=[pid],
        wholePage=pid,
        layoutOnly=True,
        prompt="美化整页排版",
    )
    assert post(owner, "sync")["rev"] == locked_snap["rev"]

    # Unlock page to test Subcase D (database lock / host page lock before create_record approve)
    # and Subcase E (locking page after approve blocks undo).
    unlocked = copy.deepcopy(locked_snap["doc"]["pages"][pid])
    unlocked["locked"] = False
    commit(owner, locked_snap, {pid: unlocked})

    did, _ = make_inline_db(owner, pid, title="锁库测试", row_titles=("初始行",))
    db_plan_1 = generate_plan(editor, dbs=[did], prompt="新增一条记录")["plan"]
    snap = post(owner, "sync")
    locked_db = copy.deepcopy(snap["doc"]["dbs"][did])
    locked_db["locked"] = True
    commit(owner, snap, dbs={did: locked_db})
    after_db_lock = post(owner, "sync")
    request(editor, "approve", 409, id=db_plan_1["id"], shared=True)
    assert post(owner, "sync")["rev"] == after_db_lock["rev"]
    assert len(post(owner, "sync")["doc"]["dbs"][did]["order"]) == 1

    # Unlock DB, queue another record plan, then lock the host page before approve.
    unlocked_db = copy.deepcopy(after_db_lock["doc"]["dbs"][did])
    unlocked_db["locked"] = False
    commit(owner, after_db_lock, dbs={did: unlocked_db})
    db_plan_2 = generate_plan(editor, dbs=[did], prompt="新增一条记录")["plan"]
    snap = post(owner, "sync")
    host_locked = copy.deepcopy(snap["doc"]["pages"][pid])
    host_locked["locked"] = True
    commit(owner, snap, {pid: host_locked})
    after_host_lock = post(owner, "sync")
    request(editor, "approve", 409, id=db_plan_2["id"], shared=True)
    assert post(owner, "sync")["rev"] == after_host_lock["rev"]
    assert len(post(owner, "sync")["doc"]["dbs"][did]["order"]) == 1

    # Unlock host page, approve an append, then lock the page -> undo must be rejected (409).
    host_unlocked = copy.deepcopy(after_host_lock["doc"]["pages"][pid])
    host_unlocked["locked"] = False
    commit(owner, after_host_lock, {pid: host_unlocked})
    applied_plan = generate_plan(owner, pages=[pid], prompt="追加一段文字")["plan"]
    request(owner, "approve", id=applied_plan["id"], shared=True)
    snap = post(owner, "sync")
    relocked = copy.deepcopy(snap["doc"]["pages"][pid])
    relocked["locked"] = True
    commit(owner, snap, {pid: relocked})
    after_relock = post(owner, "sync")
    request(owner, "undo", 409, id=applied_plan["id"])
    assert post(owner, "sync")["rev"] == after_relock["rev"]
    assert post(owner, "sync")["doc"]["pages"][pid]["locked"] is True


# =============================================================================
# 4. Undo preserves another member's different-block edits & refuses same-block
# =============================================================================


def test_undo_preserves_collaborator_edits_on_different_blocks(models):
    app, owner, _, _ = models
    pid, before = seed_blocks(owner, texts=("首段原文", "中段原文", "末段原文"))
    editor, editor_id = add_ai_member(app, owner, "collab_diff_undo")
    post(owner, "grant", page=pid, target=editor_id, role=4)

    # Direction 1: Owner approves AI append -> Collaborator edits different blocks
    # (inserts before, edits first block, appends after) -> Owner undo succeeds & preserves all.
    finished = generate_plan(owner, pages=[pid], prompt="追加一段文字", remember=True)
    plan_id = finished["plan"]["id"]
    chat_id = finished["chat"]
    ai_block_id = finished["plan"]["operations"][0]["block"]
    request(owner, "approve", id=plan_id, shared=True)

    collab_snap = post(editor, "sync")
    page = copy.deepcopy(collab_snap["doc"]["pages"][pid])
    assert page["blocks"][-1]["id"] == ai_block_id
    collab_head = api.make_block("text", "协作者在顶部插入的区块")
    collab_tail = api.make_block("text", "协作者在尾部新增的区块")
    page["blocks"][0]["html"] = "协作者修改后的首段"
    page["blocks"] = [collab_head, *page["blocks"], collab_tail]
    commit(editor, collab_snap, {pid: page})

    request(owner, "undo", id=plan_id)
    after = post(owner, "sync")["doc"]["pages"][pid]["blocks"]
    assert all(b["id"] != ai_block_id for b in after)
    assert [b["html"] for b in after] == [
        "协作者在顶部插入的区块",
        "协作者修改后的首段",
        "中段原文",
        "末段原文",
        "协作者在尾部新增的区块",
    ]
    assert request(owner, "chat", id=chat_id)["messages"][-1]["plan"]["status"] == "已撤销"
    request(owner, "undo", 409, id=plan_id)

    # Direction 2: Collaborator approves AI append -> Owner edits a different block
    # -> Collaborator undo succeeds & preserves owner's edit.
    collab_finished = generate_plan(editor, pages=[pid], prompt="追加一段文字", remember=True)
    collab_plan_id = collab_finished["plan"]["id"]
    collab_ai_id = collab_finished["plan"]["operations"][0]["block"]
    request(editor, "approve", id=collab_plan_id, shared=True)

    owner_snap = post(owner, "sync")
    owner_page = copy.deepcopy(owner_snap["doc"]["pages"][pid])
    owner_page["blocks"][2]["html"] = "所有者更新后的中段"
    commit(owner, owner_snap, {pid: owner_page})

    request(editor, "undo", id=collab_plan_id)
    final_blocks = post(owner, "sync")["doc"]["pages"][pid]["blocks"]
    assert all(b["id"] != collab_ai_id for b in final_blocks)
    assert final_blocks[2]["html"] == "所有者更新后的中段"
    assert len(final_blocks) == len(after)

    # Direction 3: Rebase-then-undo chain — collaborator edits block 1 BEFORE approve
    # (triggering rebase_writes) AND edits block 3 AFTER approve; owner undo must remove
    # only the AI block while preserving both pre-approve and post-approve edits.
    chain_finished = generate_plan(owner, pages=[pid], prompt="追加一段文字", remember=True)
    chain_plan_id = chain_finished["plan"]["id"]
    chain_ai_id = chain_finished["plan"]["operations"][0]["block"]

    pre_snap = post(editor, "sync")
    pre_page = copy.deepcopy(pre_snap["doc"]["pages"][pid])
    pre_page["blocks"][1]["html"] = "审批前协作者修改"
    commit(editor, pre_snap, {pid: pre_page})

    request(owner, "approve", id=chain_plan_id, shared=True)

    post_snap = post(editor, "sync")
    post_page = copy.deepcopy(post_snap["doc"]["pages"][pid])
    post_page["blocks"][3]["html"] = "审批后协作者修改"
    commit(editor, post_snap, {pid: post_page})

    request(owner, "undo", id=chain_plan_id)
    chain_blocks = post(owner, "sync")["doc"]["pages"][pid]["blocks"]
    assert all(b["id"] != chain_ai_id for b in chain_blocks)
    assert chain_blocks[1]["html"] == "审批前协作者修改"
    assert chain_blocks[3]["html"] == "审批后协作者修改"


def test_undo_rejects_same_block_title_child_live_focus_and_non_append_edits(models):
    app, owner, _, _ = models
    pid, _ = seed_blocks(owner, texts=("第一段", "第二段", "第三段"))
    editor, editor_id = add_ai_member(app, owner, "collab_same_undo")
    post(owner, "grant", page=pid, target=editor_id, role=4)

    # Case A: Collaborator modifies the SAME block inserted by AI -> undo 409, preserves edit.
    plan_a = generate_plan(owner, pages=[pid], prompt="追加一段文字", remember=True)
    request(owner, "approve", id=plan_a["plan"]["id"], shared=True)
    snap = post(editor, "sync")
    page = copy.deepcopy(snap["doc"]["pages"][pid])
    page["blocks"][-1]["html"] = "协作者改写了AI新增区块"
    commit(editor, snap, {pid: page})
    after_collab = post(owner, "sync")

    request(owner, "undo", 409, id=plan_a["plan"]["id"])
    check = post(owner, "sync")
    assert check["rev"] == after_collab["rev"]
    assert check["doc"]["pages"][pid]["blocks"][-1]["html"] == "协作者改写了AI新增区块"
    assert request(owner, "chat", id=plan_a["chat"])["messages"][-1]["plan"]["status"] == "已执行"

    # Case B: Collaborator adds an indented child directly beneath the AI block -> undo 409.
    plan_b = generate_plan(owner, pages=[pid], prompt="追加一段文字", remember=True)
    request(owner, "approve", id=plan_b["plan"]["id"], shared=True)
    snap = post(editor, "sync")
    page = copy.deepcopy(snap["doc"]["pages"][pid])
    page["blocks"].append(api.make_block("text", "协作者挂在AI块下的子段", depth=1))
    commit(editor, snap, {pid: page})
    after_child = post(owner, "sync")

    request(owner, "undo", 409, id=plan_b["plan"]["id"])
    assert post(owner, "sync")["rev"] == after_child["rev"]
    assert post(owner, "sync")["doc"]["pages"][pid]["blocks"][-1]["html"] == "协作者挂在AI块下的子段"

    # Case C: Collaborator modifies the SAME title after AI update_page rename -> undo 409.
    plan_c = generate_plan(owner, pages=[pid], prompt="给这个页面改名", remember=True)
    request(owner, "approve", id=plan_c["plan"]["id"], shared=True)
    assert post(owner, "sync")["doc"]["pages"][pid]["title"] == "更新后的计划"
    snap = post(editor, "sync")
    page = copy.deepcopy(snap["doc"]["pages"][pid])
    page["title"] = "协作者定稿标题"
    commit(editor, snap, {pid: page})
    after_title = post(owner, "sync")

    request(owner, "undo", 409, id=plan_c["plan"]["id"])
    assert post(owner, "sync")["rev"] == after_title["rev"]
    assert post(owner, "sync")["doc"]["pages"][pid]["title"] == "协作者定稿标题"
    assert request(owner, "chat", id=plan_c["chat"])["messages"][-1]["plan"]["status"] == "已执行"

    # Case D: Live collaborator WebSocket cursor on the AI block blocks undo (409);
    # moving focus to a different edited block permits undo (200) and keeps the edit.
    plan_d = generate_plan(owner, pages=[pid], prompt="追加一段文字", remember=True)
    ai_block_d = plan_d["plan"]["operations"][0]["block"]
    request(owner, "approve", id=plan_d["plan"]["id"], shared=True)
    snap = post(editor, "sync")
    page = copy.deepcopy(snap["doc"]["pages"][pid])
    other_block_id = page["blocks"][0]["id"]
    page["blocks"][0]["html"] = "协作者实时编辑首段"
    commit(editor, snap, {pid: page})

    with editor.websocket_connect("/live", headers={"origin": ORIGIN}) as ws:
        ws.send_json({"page": pid, "user": editor_id, "block": ai_block_d})
        wait_presence(ws, ai_block_d)
        request(owner, "undo", 409, id=plan_d["plan"]["id"])
        assert any(b["id"] == ai_block_d for b in post(owner, "sync")["doc"]["pages"][pid]["blocks"])

        ws.send_json({"page": pid, "user": editor_id, "block": other_block_id})
        wait_presence(ws, other_block_id)
        request(owner, "undo", id=plan_d["plan"]["id"])
        final_d = post(owner, "sync")["doc"]["pages"][pid]["blocks"]
        assert all(b["id"] != ai_block_d for b in final_d)
        assert final_d[0]["html"] == "协作者实时编辑首段"

    # Case E: Baseline contract for non-append AI edit (edit_blocks top-insert):
    # only append_markdown supports post-edit surgical block undo; non-append edits
    # fail closed (409) if any later revision exists, preserving collaborator edits.
    plan_e = generate_plan(owner, pages=[pid], wholePage=pid, prompt="第一行插入一段", remember=True)
    assert plan_e["plan"]["operations"][0]["tool"] == "edit_blocks"
    request(owner, "approve", id=plan_e["plan"]["id"], shared=True)
    snap = post(editor, "sync")
    page = copy.deepcopy(snap["doc"]["pages"][pid])
    page["blocks"][-1]["html"] = "协作者修改末段"
    commit(editor, snap, {pid: page})
    after_e = post(owner, "sync")
    request(owner, "undo", 409, id=plan_e["plan"]["id"])
    assert post(owner, "sync")["rev"] == after_e["rev"]
    assert post(owner, "sync")["doc"]["pages"][pid]["blocks"][-1]["html"] == "协作者修改末段"


def test_mcp_undo_preserves_collaborator_different_block_and_rejects_same_block(server):
    app, owner, _ = server
    pid, _ = seed_blocks(owner, texts=("MCP 首段", "MCP 次段"))
    editor = add(app, owner, "mcp_collab")
    editor_id = post(editor, "me")["user"]["id"]
    post(owner, "grant", page=pid, target=editor_id, role=4)
    tool = mcp_pat_tool(app, owner, rights=("read", "update"), pages=[pid], approval="ask")

    # Round 1: Collaborator edits a different block -> MCP undo succeeds and preserves edit.
    first = tool("append_markdown", page_id=pid, markdown="MCP 追加段一")
    assert first["pending"]
    post(owner, "mcp-review", id=first["approvalId"], decision="approve")
    snap = post(editor, "sync")
    page = copy.deepcopy(snap["doc"]["pages"][pid])
    page["blocks"][0]["html"] = "协作者修改首段"
    page["blocks"].append(api.make_block("text", "协作者新尾部"))
    commit(editor, snap, {pid: page})

    undone = post(owner, "mcp-review", id=first["approvalId"], decision="undo")
    assert undone["status"] == "undone"
    blocks = post(owner, "sync")["doc"]["pages"][pid]["blocks"]
    assert [b["html"] for b in blocks] == ["协作者修改首段", "MCP 次段", "协作者新尾部"]

    # Round 2: Collaborator edits the AI/MCP appended block itself -> MCP undo 409, preserves edit.
    second = tool("append_markdown", page_id=pid, markdown="MCP 追加段二")
    post(owner, "mcp-review", id=second["approvalId"], decision="approve")
    snap = post(editor, "sync")
    page = copy.deepcopy(snap["doc"]["pages"][pid])
    page["blocks"][-1]["html"] = "协作者覆盖了 MCP 追加段"
    commit(editor, snap, {pid: page})
    before_undo = post(owner, "sync")

    post(owner, "mcp-review", 409, id=second["approvalId"], decision="undo")
    after_undo = post(owner, "sync")
    assert after_undo["rev"] == before_undo["rev"]
    assert after_undo["doc"]["pages"][pid]["blocks"][-1]["html"] == "协作者覆盖了 MCP 追加段"
    activity = post(owner, "mcp-connections")["activity"]
    entry = next(item for item in activity if item["id"] == second["approvalId"])
    assert entry["status"] == "applied"


# =============================================================================
# 5. Uncommitted or failed multi-operation proposals leave zero partial writes
# =============================================================================


def test_multi_op_plan_failures_leave_zero_partial_writes(models):
    app, owner, _, _ = models
    pid, _ = seed_blocks(owner, texts=("项目背景", "目标拆解"))
    editor, editor_id = add_ai_member(app, owner, "collab_atomic")
    post(owner, "grant", page=pid, target=editor_id, role=4)

    # 5a: Pending multi-op plan on shared page + unconfirmed shared=False -> 409, zero writes.
    snap0 = post(owner, "sync")
    plan1 = generate_plan(owner, pages=[pid], prompt="在当前页面创建问题跟踪数据库和看板", remember=True)
    assert len(plan1["plan"]["operations"]) == 5
    assert plan1["plan"]["audience"] == "shared"
    assert post(owner, "sync")["rev"] == snap0["rev"]
    assert post(owner, "sync")["doc"] == snap0["doc"]

    request(owner, "approve", 409, id=plan1["plan"]["id"])
    assert post(owner, "sync")["rev"] == snap0["rev"]
    assert post(owner, "sync")["doc"] == snap0["doc"]

    # 5b: Concurrent structural conflict on pid before approve -> 409, zero DB/view/record leaks.
    collab_snap = post(editor, "sync")
    collab_page = copy.deepcopy(collab_snap["doc"]["pages"][pid])
    collab_page["blocks"].append(api.make_block("text", "协作者并发插入段"))
    commit(editor, collab_snap, {pid: collab_page})
    after_conflict = post(owner, "sync")

    request(owner, "approve", 409, id=plan1["plan"]["id"], shared=True)
    check = post(owner, "sync")
    assert check["rev"] == after_conflict["rev"]
    assert check["doc"] == after_conflict["doc"]
    assert check["doc"]["dbs"] == {}
    assert set(check["doc"]["pages"]) == {pid}

    # 5c: Target page locked before approve -> 409, zero partial writes.
    plan2 = generate_plan(owner, pages=[pid], prompt="在当前页面创建问题跟踪数据库和看板", remember=True)
    snap_pre_lock = post(owner, "sync")
    locked = copy.deepcopy(snap_pre_lock["doc"]["pages"][pid])
    locked["locked"] = True
    commit(owner, snap_pre_lock, {pid: locked})
    after_lock = post(owner, "sync")

    request(owner, "approve", 409, id=plan2["plan"]["id"], shared=True)
    check = post(owner, "sync")
    assert check["rev"] == after_lock["rev"]
    assert check["doc"] == after_lock["doc"]
    assert check["doc"]["dbs"] == {}
    assert set(check["doc"]["pages"]) == {pid}


def test_multi_op_rewrite_db_record_presence_and_revoke_zero_partial_writes(models):
    app, owner, _, _ = models
    pid, _ = seed_blocks(owner, texts=("原有正文一", "原有正文二"))
    editor, editor_id = add_ai_member(app, owner, "collab_listdb")
    post(owner, "grant", page=pid, target=editor_id, role=4)

    # 5d: 3-op plan (rewrite_page + create_database + create_record) blocked by live WS presence
    # on a block being rewritten -> 409, zero partial writes.
    snap0 = post(owner, "sync")
    b0_id = snap0["doc"]["pages"][pid]["blocks"][0]["id"]
    plan_owner = generate_plan(
        owner, pages=[pid], wholePage=pid, prompt="把当前页面改成列表数据库", remember=True
    )
    assert [op["tool"] for op in plan_owner["plan"]["operations"]] == [
        "rewrite_page",
        "create_database",
        "create_record",
    ]
    with editor.websocket_connect("/live", headers={"origin": ORIGIN}) as ws:
        ws.send_json({"page": pid, "user": editor_id, "block": b0_id})
        wait_presence(ws, b0_id)
        err = request(owner, "approve", 409, id=plan_owner["plan"]["id"], shared=True)
        assert "协作者" in err["error"]
        check = post(owner, "sync")
        assert check["rev"] == snap0["rev"]
        assert check["doc"] == snap0["doc"]
        assert check["doc"]["dbs"] == {}
        assert set(check["doc"]["pages"]) == {pid}

    # 5e: Collaborator's 3-op plan fails when collaborator is downgraded before approve -> zero partial writes.
    plan_collab = generate_plan(
        editor, pages=[pid], wholePage=pid, prompt="把当前页面改成列表数据库", remember=True
    )
    post(owner, "grant", page=pid, target=editor_id, role=1)
    before_revoke = post(owner, "sync")
    request(editor, "approve", 409, id=plan_collab["plan"]["id"], shared=True)
    after_revoke = post(owner, "sync")
    assert after_revoke["rev"] == before_revoke["rev"]
    assert after_revoke["doc"] == before_revoke["doc"]
    assert after_revoke["doc"]["dbs"] == {}


def test_independent_multi_record_plan_failures_leave_zero_partial_writes(models):
    _, owner, _, _ = models
    pid, _ = seed_blocks(owner)
    did, existing_rows = make_inline_db(owner, pid, title="内容池", row_titles=("原始记录",))
    before = post(owner, "sync")

    plan = generate_plan(owner, dbs=[did], prompt="新增两条记录", remember=True)["plan"]
    assert plan["independent"] and len(plan["operations"]) == 2
    rec0 = plan["operations"][0]["record"]

    # Invalid selected list mixing one valid ID and one bogus ID -> 422, neither record written.
    request(owner, "approve", 422, id=plan["id"], selected=[rec0, "nonexistentRecordId"])
    after_bad_select = post(owner, "sync")
    assert after_bad_select["rev"] == before["rev"]
    assert after_bad_select["doc"] == before["doc"]

    # Modifying an existing record read during query_database invalidates the plan -> 409, zero records written.
    snap = post(owner, "sync")
    row_page = copy.deepcopy(snap["doc"]["pages"][existing_rows[0]])
    row_page["title"] = "已改动的原始记录"
    commit(owner, snap, {existing_rows[0]: row_page})
    after_row_edit = post(owner, "sync")

    request(owner, "approve", 409, id=plan["id"])
    check = post(owner, "sync")
    assert check["rev"] == after_row_edit["rev"]
    assert check["doc"] == after_row_edit["doc"]
    assert check["doc"]["dbs"][did]["order"] == existing_rows


def test_mcp_batch_failure_at_call_and_review_leaves_zero_partial_writes(server):
    app, owner, _ = server
    pid, before = seed_blocks(owner, texts=("批量基准段",))
    tool = mcp_pat_tool(app, owner, rights=("read", "create", "update"), all=True, approval="ask")

    # 5f: Batch fails on 2nd operation at call time -> 1st operation's create_page must NOT persist.
    tool(
        "batch",
        status=404,
        if_revision=before["rev"],
        operations=[
            {"tool": "create_page", "arguments": {"title": "不应落地的批量页"}},
            {"tool": "edit_block", "arguments": {"page_id": pid, "block_id": "missingBlockId", "text": "x"}},
        ],
    )
    after_call_err = post(owner, "sync")
    assert after_call_err["rev"] == before["rev"]
    assert after_call_err["doc"] == before["doc"]

    # 5g: Valid 2-op batch queued for review, then target page locked before approve -> 409, zero partial writes.
    queued = tool(
        "batch",
        if_revision=before["rev"],
        operations=[
            {"tool": "create_page", "arguments": {"title": "待审批批量页"}},
            {"tool": "append_markdown", "arguments": {"page_id": pid, "markdown": "待审批批量段"}},
        ],
    )
    assert queued["pending"]
    assert post(owner, "sync")["doc"] == before["doc"]

    snap = post(owner, "sync")
    locked = copy.deepcopy(snap["doc"]["pages"][pid])
    locked["locked"] = True
    commit(owner, snap, {pid: locked})
    after_lock = post(owner, "sync")

    for decision in ("approve", "reject"):
        conflict = post(owner, "mcp-review", 409, id=queued["approvalId"], decision=decision)
        assert conflict["code"] == "revision_conflict" and conflict["revision"] == after_lock["rev"]
    activity = post(owner, "mcp-connections")["activity"]
    stale = next(row for row in activity if row["id"] == queued["approvalId"])
    assert stale["status"] == "stale" and not stale["targets"] and not stale["details"]
    after_fail_approve = post(owner, "sync")
    assert after_fail_approve["rev"] == after_lock["rev"]
    assert after_fail_approve["doc"] == after_lock["doc"]
    assert all(p["title"] != "待审批批量页" for p in after_fail_approve["doc"]["pages"].values())

    # 5h: Reject a fresh, valid batch. The stale batch above has no pending decision.
    fresh = tool(
        "batch",
        if_revision=after_lock["rev"],
        operations=[
            {"tool": "create_page", "arguments": {"title": "待拒绝的批量页"}},
            {"tool": "create_page", "arguments": {"title": "同批次的另一页"}},
        ],
    )
    assert fresh["pending"] and fresh["approvalId"] != queued["approvalId"]
    rejected = post(owner, "mcp-review", id=fresh["approvalId"], decision="reject")
    assert rejected["status"] == "rejected"
    post(owner, "mcp-review", 409, id=fresh["approvalId"], decision="approve")
    assert post(owner, "sync")["rev"] == after_lock["rev"]
    assert post(owner, "sync")["doc"] == after_lock["doc"]


@pytest.mark.parametrize("rebase", [False, True])
def test_inline_retry_replays_original_request_even_after_rebase(server, rebase):
    _, owner, _ = server
    pid, before = seed_blocks(owner)
    page = copy.deepcopy(before["doc"]["pages"][pid])
    page["blocks"][1]["html"] = "行内写入"
    payload = dict(
        request="inline-first-save", aiWrite=True,
        versions=before["versions"], delta={"pages": {pid: page}},
        since=before["rev"], access=before["access"],
    )
    if rebase:
        concurrent = before["doc"]["pages"][pid]
        concurrent["blocks"][0]["html"] = "另一位作者"
        commit(owner, before, {pid: concurrent})
    first = post(owner, "commit", **payload)
    after = post(owner, "sync")
    later = after["doc"]["pages"][pid]
    later["blocks"][2]["html"] = "稍后写入"
    commit(owner, after, {pid: later})
    replay = post(owner, "commit", **payload)
    assert replay["duplicate"] and replay["commit"] == first["commit"]
    page["blocks"][1]["html"] = "不能复用相同的操作标识"
    post(owner, "commit", 409, **payload)
    end = post(owner, "sync")
    assert end["rev"] == first["commit"] + 1
    assert [b["html"] for b in end["doc"]["pages"][pid]["blocks"]] == [
        "另一位作者" if rebase else "第一段原文", "行内写入", "稍后写入",
    ]


def test_public_link_accepts_manual_edits_but_not_inline_ai(server):
    from conftest import public

    app, owner, _ = server
    pid, _ = seed_blocks(owner)
    guest, path, view = public(app, owner, pid)
    page = view["doc"]["pages"][pid]
    page["blocks"][0]["html"] = "访客手动编辑"
    payload = dict(delta={"pages": {pid: page}}, versions=view["versions"])
    for marker in ({"aiWrite": True}, {"label": "AI · 插入内容"}):
        post(guest, "commit", 403, path, **payload, **marker)
    post(guest, "commit", 200, path, **payload)
    post(guest, "commit", 403, path, **payload, aiWrite=True)
    assert post(owner, "sync")["doc"]["pages"][pid]["blocks"][0]["html"] == "访客手动编辑"


def test_mcp_stale_precondition_checked_before_page_loading(server):
    app, owner, _ = server
    pid, state = seed_blocks(owner)
    allowed = api.make_page("工具可用页面")
    commit(owner, state, {allowed["id"]: allowed})
    _, (row,) = make_inline_db(owner, pid)
    tool = mcp_pat_tool(app, owner, pages=[allowed["id"]])
    for target in (allowed["id"], pid, row, "unknown"):
        tool("append_markdown", 409, page_id=target, markdown="已过期", if_revision=0)
    tool("append_markdown", 404, page_id=pid, markdown="未授权")
    assert "已过期" not in str(post(owner, "sync")["doc"])


@pytest.mark.parametrize("audience", ["public", "shared"])
@pytest.mark.parametrize("approval", ["ask", "review"])
def test_mcp_new_subrecord_inherits_parent_review(server, audience, approval):
    app, owner, _ = server
    pid, _ = seed_blocks(owner)
    did, (rid,) = make_inline_db(owner, pid)
    state = post(owner, "sync")
    db = state["doc"]["dbs"][did]
    db["subitems"] = True
    commit(owner, state, dbs={did: db})
    if audience == "public":
        post(owner, "link", page=rid, role=1)
    else:
        peer = add(app, owner, "reader")
        post(owner, "grant", page=rid, target=post(peer, "me")["user"]["id"], role=1)
    tool = mcp_pat_tool(app, owner, pages=[pid], dbs=[did], approval=approval)
    before = post(owner, "sync")
    args = dict(database_id=did, parent_record_id=rid, title="新子记录")
    if approval == "review":
        missing = tool("create_record", 409, **args)
        assert missing["code"] == "revision_required" and missing["revision"] == before["rev"]
    args["if_revision"] = before["rev"]
    preview = tool("create_record", dry_run=True, **args)
    assert preview["audience"] == audience and preview["requiresApproval"] == (approval == "ask")
    assert post(owner, "sync")["doc"] == before["doc"]
    result = tool("create_record", **args)
    if approval == "ask":
        assert result["pending"] and result["audience"] == audience
        assert post(owner, "sync")["doc"] == before["doc"]
        post(owner, "mcp-review", id=result["approvalId"], decision="approve")
    else:
        assert not result.get("pending") and result["revision"] == before["rev"] + 1
    doc = post(owner, "sync")["doc"]
    assert [p["parent"] for p in doc["pages"].values() if p["title"] == "新子记录"] == [rid]


def test_scoped_removal_keeps_externally_referenced_child_of_shared_ancestor(server):
    app, owner, _ = server
    peer = add(app, owner, "peer")
    state = post(owner, "sync")
    parent = api.make_page("父页面", state["doc"]["home"])
    child = api.make_page("继承共享", parent["id"])
    grand = api.make_page("其他页面仍在引用", child["id"])
    other = api.make_page("外部引用", state["doc"]["home"])
    other["blocks"][0]["html"] = f'<a href="#/{grand["id"]}">引用</a>'
    parent["blocks"].append(api.make_block("page", page=child["id"]))
    toggle = api.make_block("toggle", "折叠组")
    child["blocks"] = [toggle, api.make_block("page", page=grand["id"], depth=1)]
    commit(owner, state, {p["id"]: p for p in (parent, child, grand, other)})
    post(owner, "grant", page=parent["id"], target=post(peer, "me")["user"]["id"], role=4)
    tool = mcp_pat_tool(app, owner, rights=("read", "delete"), approval="ask",
                        pages=[child["id"], grand["id"], other["id"]])
    result = tool("remove_block", page_id=child["id"], block_id=toggle["id"],
                  if_revision=post(owner, "sync")["rev"])
    post(owner, "mcp-review", id=result["approvalId"], decision="approve")
    pages = post(owner, "sync")["doc"]["pages"]
    assert all(b["id"] != toggle["id"] for b in pages[child["id"]]["blocks"])
    assert not pages[grand["id"]].get("trash") and pages[grand["id"]]["parent"] == child["id"]
    tool("get_page", 404, page_id=parent["id"])


def test_mcp_undo_cannot_be_consumed_by_internal_agent(server):
    app, owner, _ = server
    pid, _ = seed_blocks(owner)
    tool = mcp_pat_tool(app, owner, approval="review", pages=[pid])
    result = tool("append_markdown", page_id=pid, markdown="MCP 专属提交")
    key = result["activityId"]
    request(owner, "undo", 409, id=key, source="mcp")
    assert "MCP 专属提交" in str(post(owner, "sync")["doc"])
    assert post(owner, "mcp-review", id=key, decision="undo")["status"] == "undone"
    assert "MCP 专属提交" not in str(post(owner, "sync")["doc"])
