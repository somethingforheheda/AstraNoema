"""Additional synthetic cases for MCP trust boundaries and result retention."""

import pytest
from starlette.testclient import TestClient

from conftest import add, commit, post
from test_mcp_writes import RIGHTS, activity, blocks, new_note
from test_remote_mcp import Remote
from test_tool_policy import connect
from team.tool_policy import TTL

import notebook_api as api


def test_legacy_pat_defaults_to_review_and_never_lists_the_token(server):
    app, owner, _ = server
    pid, _, ids = new_note(owner)
    made = post(owner, "api-create", name="Legacy sample", write=True)
    snapshot = post(owner, "mcp-connections")
    assert len(snapshot["legacy"]) == 1 and not snapshot["connections"]
    assert made["token"] not in str(snapshot)
    rev = post(owner, "sync")["rev"]
    args = dict(page_id=pid, block_id=ids[0], if_revision=rev, dry_run=True)
    cli = TestClient(app, headers={"X-Boundless": "1", "Authorization": "Bearer " + made["token"]})
    try:
        response = cli.post("/api/v1/tools/remove_block", json=args)
        assert response.status_code == 200 and response.json()["requiresApproval"]
        assert post(owner, "sync")["rev"] == rev
    finally:
        cli.close()


def test_trusted_batch_validation_failure_then_reuse_request_id(server):
    app, owner, _ = server
    pid, _, ids = new_note(owner)
    call = connect(app, owner, ("read", "update"), pages=[pid], approval="trusted")
    rev = post(owner, "sync")["rev"]
    initial = blocks(owner, pid)
    ops = [
        {"tool": "edit_block", "arguments": {"page_id": pid, "block_id": ids[0], "text": "Temporary"}},
        {"tool": "edit_block", "arguments": {"page_id": pid, "block_id": ids[1], "checked": True}},
    ]
    args = dict(operations=ops, if_revision=rev, request_id="atomic-1")
    call("batch", status=422, **args)  # Second block is plain text, not a task.
    assert post(owner, "sync")["rev"] == rev and blocks(owner, pid) == initial
    assert post(owner, "mcp-connections")["activity"] == []
    ops[1]["arguments"] = {"page_id": pid, "block_id": ids[1], "text": "Complete"}
    result = call("batch", **args)
    assert result["revision"] == rev + 1 and call("batch", **args)["replayed"]
    call("batch", status=409, **dict(args, operations=ops[:1]))
    post(owner, "mcp-review", id=result["activityId"], decision="undo")
    assert blocks(owner, pid) == initial
    assert call("batch", **args)["replayed"] and blocks(owner, pid) == initial


def test_account_readonly_also_protects_trusted_preview_and_apply(server):
    app, owner, site = server
    pid, _, _ = new_note(owner)
    call = Remote(app, owner, {"rights": ["read", "update"], "pages": [pid], "approval": "trusted"}).tool
    original = post(owner, "sync")
    with site.db(True) as db:
        db.execute(
            "INSERT OR REPLACE INTO ai_prefs(user,data) VALUES(?,?)",
            (original["user"]["id"], '{"approval":"readonly"}'),
        )
    for preview in (True, False):
        failure = call("append_markdown", page_id=pid, markdown="Not applied", dry_run=preview, failed=True)
        assert failure["status"] == 403
    assert post(owner, "sync")["rev"] == original["rev"]


def test_revoking_page_access_hides_history_and_disables_undo(server):
    app, owner, _ = server
    pid, _, _ = new_note(owner)
    peer = add(app, owner, "editor")
    user = post(peer, "me")["user"]["id"]
    post(owner, "grant", page=pid, target=user, role=4)
    call = connect(app, peer, ("read", "update"), pages=[pid], approval="trusted")
    args = dict(page_id=pid, markdown="Edits by peer", request_id="sample")
    key = call("append_markdown", **args)["activityId"]
    assert "Edits by peer" in activity(peer, key)["details"]
    post(owner, "grant", page=pid, target=user, role=0)
    row = activity(peer, key)
    assert row["targets"] == [] and row["details"] == "" and not row["undoUntil"]
    post(peer, "mcp-review", status=409, id=key, decision="undo")
    call("append_markdown", status=409, **args)
    assert "Edits by peer" in str(blocks(owner, pid))


def test_later_changes_and_undo_expiration_preserve_current_note(server):
    app, owner, site = server
    pid, _, ids = new_note(owner)
    call = connect(app, owner, ("read", "update"), pages=[pid], approval="trusted")
    rev = post(owner, "sync")["rev"]
    key = call("edit_block", page_id=pid, block_id=ids[0], if_revision=rev, text="First edit")["activityId"]
    state = post(owner, "sync")
    page = state["doc"]["pages"][pid]
    page["blocks"][0]["html"] = "Later edit"
    commit(owner, state, {pid: page})
    post(owner, "mcp-review", status=409, id=key, decision="undo")
    later = call("append_markdown", page_id=pid, markdown="Latest")["activityId"]
    with site.db(True) as db:
        for table in ("mcp_actions", "ai_undo"):
            db.execute(f"UPDATE {table} SET created=created-? WHERE id=?", (TTL + 1, later))
        db.execute("UPDATE mcp_actions SET updated=created WHERE id=?", (later,))
    assert not activity(owner, later)["details"]
    post(owner, "mcp-review", status=409, id=later, decision="undo")
    current = str(blocks(owner, pid))
    assert "Latest" in current and "Later edit" in current


def test_batch_append_reports_only_the_addition_on_an_initially_empty_page(server):
    app, owner, _ = server
    pid, _, _ = new_note(owner)
    state = post(owner, "sync")
    page = state["doc"]["pages"][pid]
    page["blocks"] = [page["blocks"][1]]
    commit(owner, state, {pid: page})
    call = connect(app, owner, ("read", "update"), pages=[pid], approval="trusted")
    rev = post(owner, "sync")["rev"]
    op = {"tool": "append_markdown", "arguments": {"page_id": pid, "markdown": "Today"}}
    result = call("batch", operations=[op], if_revision=rev)
    details = activity(owner, result["activityId"])["details"]
    assert "新增：Today" in details and "删除" not in details


@pytest.mark.parametrize("mode", ["trusted", "ask"])
def test_append_history_keeps_a_literal_argument_heading_in_the_note(server, mode):
    app, owner, _ = server
    pid, _, _ = new_note(owner)
    grant = {"rights": ["read", "update"], "pages": [pid], "approval": mode}
    call = Remote(app, owner, grant).tool if mode == "ask" else connect(app, owner, **grant)
    # One fenced block preserves the literal newlines in both Markdown parsers.
    body = "工具说明\n\n操作参数\n必须保留这一行"
    result = call("append_markdown", page_id=pid, markdown=f"```text\n{body}\n```")
    if mode == "ask":
        key = result["approvalId"]
        post(owner, "mcp-review", id=key, decision="approve")
    else:
        key = result["activityId"]
    assert "必须保留这一行" in str(blocks(owner, pid))
    details = activity(owner, key)["details"]
    assert body in details
    assert '"page_id"' not in details and '"markdown"' not in details


@pytest.mark.parametrize("read_count", [100, 400])
def test_recent_approval_survives_read_traffic_until_undo_expires(server, read_count):
    app, owner, site = server
    pid, _, _ = new_note(owner)
    original = blocks(owner, pid)
    call = connect(app, owner, ("read", "update"), pages=[pid], approval="ask")
    key = call("append_markdown", page_id=pid, markdown="Recent addition")["approvalId"]
    post(owner, "mcp-review", id=key, decision="approve")
    call("get_page", page_id=pid)
    with site.db(True) as db:
        # Simulate crossing the proposal deadline immediately after approval.
        # Keep the actual application time and undo receipt intact.
        db.execute("UPDATE mcp_actions SET created=updated-? WHERE id=?", (TTL + 1, key))
        # Reuse a real read event to avoid hundreds of HTTP calls per backend.
        db.executemany(
            """INSERT INTO mcp_actions(id,user,tool,status,created,updated,data)
               SELECT ?,user,tool,status,created,updated,data FROM mcp_actions
               WHERE status='read' LIMIT 1""",
            [(f"sample-read-{i}",) for i in range(read_count - 2)],
        )
    call("get_page", page_id=pid)  # Exercise the normal audit cleanup query.
    with site.db() as db:
        assert db.execute("SELECT 1 FROM mcp_actions WHERE id=?", (key,)).fetchone()
    rows = post(owner, "mcp-connections")["activity"]
    assert any(row["id"] == key and row["status"] == "applied" for row in rows)
    assert "Recent addition" in next(row["details"] for row in rows if row["id"] == key)
    post(owner, "mcp-review", id=key, decision="undo")
    assert blocks(owner, pid) == original


def test_narrowing_hides_applied_targets_and_diff_while_owner_can_undo(server):
    app, owner, _ = server
    pid, other, _ = new_note(owner)
    original = blocks(owner, pid)
    spec = {"rights": ["read", "update"], "pages": [pid, other], "approval": "trusted"}
    call = connect(app, owner, **spec)
    key = call("append_markdown", page_id=pid, markdown="Temporary text")["activityId"]
    before = activity(owner, key)
    assert before["targets"][0]["id"] == pid and "Temporary text" in before["details"]
    post(owner, "mcp-restrict", id=call.id, previousApproval="trusted", grant=dict(spec, pages=[other]))
    row = activity(owner, key)
    assert row["details"] == "" and row["targets"] == []
    post(owner, "mcp-review", id=key, decision="undo")
    assert blocks(owner, pid) == original


def test_mode_roundtrip_retires_only_this_connections_pending_receipts(server):
    app, owner, _ = server
    pid, _, _ = new_note(owner)
    spec = {"rights": ["read", "update"], "pages": [pid], "approval": "ask"}
    oauth = Remote(app, owner, spec)
    key = post(owner, "mcp-connections")["connections"][0]["id"]
    pat = connect(app, owner, **spec)
    args = {"page_id": pid, "markdown": "Pending text", "request_id": "same-request"}
    old = oauth.tool("append_markdown", **args)["approvalId"]
    separate = pat("append_markdown", **args)["approvalId"]
    assert old != separate
    post(owner, "mcp-restrict", id=key, grant=dict(spec, approval="trusted"), previousApproval="ask")
    assert oauth.tool("append_markdown", failed=True, **args)["status"] == 409
    post(owner, "mcp-restrict", id=key, grant=spec, previousApproval="trusted")
    row = activity(owner, old)
    assert row["status"] == "expired" and row["details"] == "" and row["targets"] == []
    assert oauth.tool("append_markdown", failed=True, **args)["status"] == 409
    post(owner, "mcp-review", status=409, id=old, decision="approve")
    assert activity(owner, separate)["status"] == "pending"
    assert pat("append_markdown", **args)["approvalId"] == separate
    assert "Pending text" not in str(blocks(owner, pid))


@pytest.mark.parametrize("kind", ["oauth", "pat"])
def test_can_turn_off_trust_when_one_saved_target_becomes_ineligible(server, kind):
    app, owner, _ = server
    pid, other, _ = new_note(owner)
    spec = {"pages": [pid, other], "rights": ["read", "update"], "approval": "trusted"}
    call = Remote(app, owner, spec).tool if kind == "oauth" else connect(app, owner, **spec)
    key = post(owner, "mcp-connections")["connections"][0]["id"]
    post(owner, "ai-policy", page=pid, deny=True)
    args = {"page_id": other, "markdown": "Visible", "dry_run": True}
    assert not call("append_markdown", **args)["requiresApproval"]
    post(owner, "mcp-restrict", id=key, previousApproval="trusted", grant=dict(spec, approval="ask"))
    assert call("append_markdown", **args)["requiresApproval"]
    assert pid not in str(call("list_pages"))

def db_fixture(owner):
    state = post(owner, "sync")
    doc = state["doc"]
    host = doc["home"]
    created = api.write_note(doc, "create_database", {
        "page_id": host, "title": "Board", "title_column": "Task",
        "columns": [{"name": "phase", "type": "select", "options": ["Planned"]},
                    {"name": "tags", "type": "multi", "options": ["Base"]},
                    {"name": "memo", "type": "text"}],
    }, None)
    did = created["database_id"]
    row = api.write_note(doc, "create_record", {"database_id": did, "title": "Keep"}, None)["id"]
    commit(owner, state, doc["pages"], doc["dbs"])
    return host, did, row


@pytest.mark.parametrize("kind", ["option", "column", "multi"])
def test_schema_undo_keeps_existing_fields(server, kind):
    app, user, _ = server
    _, did, keep = db_fixture(user)
    old = post(user, "sync")
    before = old["doc"]["dbs"][did]["columns"]
    keys = {col["name"]: col["id"] for col in before}
    conn = Remote(app, user, dict(all=True, rights=RIGHTS, approval="trusted"))
    props = {"memo": "Still valid", "phase": "Planned"}
    if kind == "option":
        props["phase"] = "Deferred"
    if kind == "multi":
        props["tags"] = ["Base", "Extra"]
    args = dict(database_id=did, title="Undo me", properties=props)
    if kind == "column":
        props["Added"] = "Temporary"
        result = conn.tool("batch", operations=[
            {"tool": "add_property", "arguments": {"database_id": did, "column": {"name": "Added", "type": "text"}}},
            {"tool": "create_record", "arguments": args},
        ], if_revision=old["rev"])
    else:
        result = conn.tool("create_record", **args)
    applied = post(user, "sync")["doc"]
    new_id = next(pid for pid, page in applied["pages"].items() if page["title"] == "Undo me")
    assert applied["dbs"][did]["columns"] != before
    action = result["activityId"]
    post(user, "mcp-review", id=action, decision="undo")
    final = post(user, "sync")["doc"]
    assert final["dbs"][did]["columns"] == before
    reverted = final["pages"][new_id]
    assert reverted["trash"]
    assert reverted["props"][keys["memo"]] == "Still valid"
    if kind == "multi":
        assert reverted["props"][keys["tags"]] == ["Base"]
    if kind == "option":
        assert not reverted["props"].get(keys["phase"])
    if kind == "column":
        assert set(reverted["props"]) <= set(keys.values())
    assert final["pages"][keep] == old["doc"]["pages"][keep]
    assert activity(user, action)["status"] == "undone"


@pytest.mark.parametrize("kind", ["record", "database", "owner"])
def test_review_checks_the_current_database_source(server, kind):
    app, owner, _ = server
    host, did, row = db_fixture(owner)
    user = owner
    if kind != "owner":
        user = add(app, owner, "editor")
        post(owner, "grant", page=host, role=4, target=post(user, "sync")["user"]["id"])
    scope = {"dbs": [did]} if kind == "database" else {"all": True}
    conn = Remote(app, user, dict(**scope, rights=RIGHTS, approval="ask"))
    if kind == "database":
        queued = conn.tool("create_record", database_id=did, title="Pending row")
    else:
        queued = conn.tool("append_markdown", page_id=row, markdown="New words")
    assert queued["pending"]
    state = post(owner, "sync")
    root = state["doc"]["pages"][host]
    root["locked"] = True
    commit(owner, state, {host: root})
    previous = post(owner, "sync")
    result = user.post("/api/team", json={"action": "mcp-review", "id": queued["approvalId"], "decision": "approve"})
    assert result.status_code in (409, 423), result.status_code
    final = post(owner, "sync")
    assert final["doc"] == previous["doc"] and final["rev"] == previous["rev"]
    assert activity(user, queued["approvalId"])["status"] != "applied"


@pytest.mark.parametrize("through_record", [False, True])
def test_undo_inline_database_with_later_link_is_atomic(server, through_record):
    app, owner, _ = server
    first = post(owner, "sync")
    root = first["doc"]["home"]
    remote = Remote(app, owner, dict(all=True, rights=RIGHTS, approval="trusted"))
    if through_record:
        created = remote.tool("batch", operations=[
            {"tool": "create_database", "arguments": {"page_id": root, "title": "Referenced source"}},
            {"tool": "create_record", "arguments": {"database_id": {"$from": "0.database_id"}, "title": "Row"}},
        ], if_revision=first["rev"])
    else:
        created = remote.tool("create_database", page_id=root, title="Referenced source")
    state = post(owner, "sync")
    did = next(k for k, db in state["doc"]["dbs"].items() if db["title"] == "Referenced source")
    source = next(block for block in state["doc"]["pages"][root]["blocks"] if block.get("db") == did)
    page = api.make_page("Linked view")
    if through_record:
        target = state["doc"]["dbs"][did]["order"][0]
        page["blocks"] = [api.make_block("text", f'<a href="#/{target}">See this row</a>')]
    else:
        page["blocks"] = [dict(source, linked=True, id=api.new_id())]
    commit(owner, state, {page["id"]: page})
    previous = post(owner, "sync")
    action = created["activityId"]
    post(owner, "mcp-review", status=409, id=action, decision="undo")
    live = post(owner, "sync")
    assert live["doc"] == previous["doc"] and live["rev"] == previous["rev"]
    assert activity(owner, action)["status"] == "applied"
    assert remote.tool("query_database", database_id=did)["total"] == int(through_record)
    # Removing the link permits the same undo; an unsuccessful attempt
    # must not consume the receipt.
    page["blocks"] = [api.make_block("text", "No references")]
    commit(owner, live, {page["id"]: page})
    post(owner, "mcp-review", id=action, decision="undo")
    final = post(owner, "sync")["doc"]
    assert final["dbs"][did]["trash"]
    assert all(b.get("db") != did for b in final["pages"][root]["blocks"])
