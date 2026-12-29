"""Public MCP write contract. All fixtures use synthetic notes and disposable clients."""

import pytest

from conftest import add, commit, post
from test_remote_mcp import Remote, pages
from test_tool_policy import connect

import notebook_api as api

RIGHTS = ["read", "search", "create", "update", "delete", "upload"]


def activity(owner, key):
    return next(x for x in post(owner, "mcp-connections")["activity"] if x["id"] == key)


def new_note(owner):
    pid, hidden = pages(owner)
    state = post(owner, "sync")
    page = state["doc"]["pages"][pid]
    page["blocks"] = [api.make_block("text", value) for value in ("First", "", "Last", "")]
    commit(owner, state, {pid: page})
    return pid, hidden, [b["id"] for b in page["blocks"]]


def blocks(owner, pid):
    return post(owner, "sync")["doc"]["pages"][pid]["blocks"]


def test_existing_oauth_session_can_switch_from_ask_to_trusted_to_versioned(server):
    app, owner, _ = server
    pid, hidden, ids = new_note(owner)
    grant = {"pages": [pid], "rights": RIGHTS, "approval": "ask"}
    remote = Remote(app, owner, grant)
    key = post(owner, "mcp-connections")["connections"][0]["id"]
    revision = remote.tool("get_page", page_id=pid)["revision"]
    args = dict(page_id=pid, block_id=ids[1], if_revision=revision)
    assert remote.tool("remove_block", dry_run=True, **args)["requiresApproval"]
    proposed = remote.tool("remove_block", **args)["approvalId"]
    assert activity(owner, proposed)["status"] == "pending"
    safe = [{"tool": "append_markdown", "arguments": {"page_id": pid, "markdown": "Next"}}]
    assert remote.tool("batch", operations=safe, if_revision=revision, dry_run=True)["requiresApproval"]
    trusted = dict(grant, approval="trusted")
    post(owner, "mcp-restrict", status=403, id=key, grant=trusted)
    post(owner, "mcp-restrict", status=409, id=key, grant=trusted, previousApproval="review")
    post(owner, "mcp-restrict", status=403, id=key, grant=dict(trusted, all=True), previousApproval="ask")
    post(owner, "mcp-restrict", id=key, grant=trusted, previousApproval="ask")
    assert post(owner, "mcp-connections")["connections"][0]["grant"]["approval"] == "trusted"
    assert activity(owner, proposed)["status"] == "expired"
    assert not remote.tool("remove_block", dry_run=True, **args)["requiresApproval"]
    assert [b["id"] for b in blocks(owner, pid)] == ids
    assert remote.tool("append_markdown", page_id=hidden, markdown="outside", failed=True)["status"] in (403, 404)
    reply = remote.tool("remove_block", request_id="remove-one", **args)
    assert not reply.get("pending") and reply["removed_blocks"] == 1
    assert [b["id"] for b in blocks(owner, pid)] == [ids[0], *ids[2:]]
    assert remote.tool("remove_block", request_id="remove-one", **args)["replayed"]
    assert remote.tool("remove_block", failed=True, **args)["status"] == 409
    row = activity(owner, reply["activityId"])
    assert row["status"] == "applied" and "空白段落" in row["details"]
    assert "操作参数" not in row["details"] and row["undoUntil"] > row["created"]
    post(owner, "mcp-review", id=row["id"], decision="undo")
    assert [b["id"] for b in blocks(owner, pid)] == ids
    post(owner, "mcp-restrict", id=key, grant=dict(grant, approval="review"), previousApproval="trusted")
    assert activity(owner, proposed)["status"] == "expired"
    args["if_revision"] = remote.tool("get_page", page_id=pid)["revision"]
    assert not remote.tool("remove_block", dry_run=True, **args)["requiresApproval"]


@pytest.mark.parametrize("kind", ["oauth", "pat"])
def test_trusted_batch_is_atomic_includes_diff_and_undo_and_cannot_exceed_rights(server, kind):
    app, owner, _ = server
    pid, _, ids = new_note(owner)
    post(owner, "link", page=pid, role=1)
    grant = {"rights": ["read", "update", "delete"], "pages": [pid], "approval": "trusted"}

    def client(spec):
        return Remote(app, owner, spec).tool if kind == "oauth" else connect(app, owner, **spec)

    call = client(grant)
    limited = client(dict(grant, rights=["read", "update"]))
    review = client(dict(grant, approval="review"))
    page = call("get_page", page_id=pid)
    original = blocks(owner, pid)
    args = dict(if_revision=page["revision"], operations=[
        {"tool": "edit_block", "arguments": {"page_id": pid, "block_id": ids[0], "text": "Revised"}},
        {"tool": "remove_block", "arguments": {"page_id": pid, "block_id": ids[2]}},
    ])
    assert not review("batch", dry_run=True, **args)["requiresApproval"]
    if kind == "oauth":
        assert limited("batch", failed=True, **args)["status"] == 403
    else:
        limited("batch", status=403, **args)
    preview = call("batch", dry_run=True, **args)
    assert not preview["requiresApproval"] and preview["audience"] == "public"
    assert blocks(owner, pid) == original
    result = call("batch", **args)
    assert "approvalId" not in result and result["revision"] == page["revision"] + 1
    assert [b["html"] for b in blocks(owner, pid)] == ["Revised", "", ""]
    row = activity(owner, result["activityId"])
    assert "First → Revised" in row["details"] and "删除：Last" in row["details"]
    assert "操作参数" not in row["details"]
    post(owner, "mcp-review", id=row["id"], decision="undo")
    assert blocks(owner, pid) == original
    assert activity(owner, row["id"])["status"] == "undone"


def test_only_the_account_owner_can_relax_approval_and_no_mcp_call_can_override_it(server):
    app, owner, _ = server
    pid, hidden, _ = new_note(owner)
    peer = add(app, owner, "peer")
    grant = {"rights": ["read", "update"], "pages": [pid], "approval": "ask"}
    pat = connect(app, owner, **grant)
    trusted = dict(grant, approval="trusted")
    change = dict(id=pat.id, grant=trusted, previousApproval="ask")
    post(peer, "mcp-restrict", status=403, **change)
    post(pat.client, "mcp-restrict", status=403, **change)
    post(owner, "mcp-restrict", status=403, **{**change, "grant": dict(trusted, rights=RIGHTS)})
    post(owner, "mcp-restrict", status=403, **{**change, "grant": dict(trusted, pages=[pid, hidden])})
    post(owner, "mcp-restrict", status=422, **{**change, "grant": dict(trusted, approval="unknown")})
    post(owner, "mcp-restrict", status=422, **{**change, "grant": dict(trusted, rights=["read"])})
    append = dict(page_id=pid, markdown="hello")
    assert pat("append_markdown", dry_run=True, **append)["requiresApproval"]
    post(owner, "mcp-restrict", **change)
    assert not pat("append_markdown", dry_run=True, **append)["requiresApproval"]
    receipt = pat("append_markdown", **append)
    assert "hello" in activity(owner, receipt["activityId"])["details"]
    assert post(peer, "mcp-connections")["activity"] == []
    post(owner, "mcp-restrict", id=pat.id, grant=grant, previousApproval="trusted")
    assert pat("append_markdown", dry_run=True, **append)["requiresApproval"]
    assert not activity(owner, receipt["activityId"])["details"]
    post(owner, "mcp-disconnect", id=pat.id)
    pat("append_markdown", status=401, **append)


def test_trust_does_not_replace_page_permissions_or_model_policy(server):
    app, owner, _ = server
    pid, _, _ = new_note(owner)
    peer = add(app, owner, "reader")
    post(owner, "grant", page=pid, target=post(peer, "me")["user"]["id"], role=1)
    call = Remote(app, peer, {"all": True, "rights": RIGHTS, "approval": "trusted"}).tool
    assert call("get_page", page_id=pid)["id"] == pid
    assert call("append_markdown", failed=True, page_id=pid, markdown="cannot write")["status"] in (403, 423)
    post(owner, "ai-policy", page=pid, deny=True)
    assert call("get_page", failed=True, page_id=pid)["status"] in (403, 404)
    assert "cannot write" not in str(blocks(owner, pid))


def test_trusted_trash_and_restore_remain_reversible_and_revision_checked(server):
    app, owner, _ = server
    pid, _, _ = new_note(owner)
    call = Remote(app, owner, {"all": True, "rights": RIGHTS, "approval": "trusted"}).tool
    rev = call("get_page", page_id=pid)["revision"]
    assert not call("trash_page", page_id=pid, if_revision=rev, dry_run=True)["requiresApproval"]
    trashed = call("trash_page", page_id=pid, if_revision=rev)
    assert trashed["activityId"] and post(owner, "sync")["doc"]["pages"][pid]["trash"]
    assert call("restore_page", page_id=pid, if_revision=rev, failed=True)["status"] == 409
    restored = call("restore_page", page_id=pid, if_revision=trashed["revision"])
    assert restored["activityId"] and not post(owner, "sync")["doc"]["pages"][pid].get("trash")


@pytest.mark.parametrize("via", ["page", "record", "append", "batch"])
def test_markdown_separators_are_not_blocks(server, via):
    app, owner, _ = server
    call = Remote(app, owner, {"all": True, "rights": RIGHTS, "approval": "trusted"}).tool
    content = (
        "\n# 例子\n\n第一段。\n第二行。\n  \n\t\n第二段。\n\n\n"
        "- 第一项\n- 第二项\n\n1. 编号\n\n"
        "~~~py\nprint(1)\n\n  print(2)\n~~~\n\n"
        "![示意图](https://example.invalid/sample.png)\n\n"
        "| 列 | 值 |\n| --- | --- |\n| A | B |\n\n结尾\n\n"
    ).replace("\n", "\r\n")
    if via == "page":
        pid = call("create_page", title="文章", markdown=content)["id"]
    elif via == "record":
        db = call("create_database", title="归档")
        pid = call("create_record", database_id=db["database_id"], title="记录", markdown=content)["id"]
    else:
        page = call("create_page", title="补充")
        pid = page["id"]
        args = {"page_id": pid, "markdown": content}
        if via == "append":
            call("append_markdown", **args)
        else:
            call("batch", operations=[{"tool": "append_markdown", "arguments": args}], if_revision=page["revision"])
    page = call("get_page", page_id=pid)
    rows = page["blocks"]
    assert len(rows) == page["total_blocks"] == 10
    assert [b["type"] for b in rows[:7]] == ["h1", "text", "text", "bullet", "bullet", "number", "code"]
    assert rows[1]["text"] == "第一段。\n第二行。" and rows[2]["text"] == "第二段。"
    assert rows[6]["text"] == "print(1)\n\n  print(2)"
    assert "示意图" in page["markdown"] and "https://example.invalid/sample.png" in page["markdown"]
    assert rows[8]["type"] == "table" and rows[9]["text"] == "结尾"
    assert not any(b["type"] == "text" and not b["text"].strip() for b in rows)


def test_real_blank_paragraphs_survive_append_and_undo(server):
    app, owner, _ = server
    pid, _, original_ids = new_note(owner)
    call = connect(app, owner, ("read", "update"), pages=[pid], approval="trusted")
    before = blocks(owner, pid)
    assert [b["id"] for b in before] == original_ids
    call("append_markdown", status=422, page_id=pid, markdown=" \n\n\t \n")
    assert blocks(owner, pid) == before
    result = call("append_markdown", page_id=pid, markdown="\n\n追加一。\n\n追加二。\n\n")
    after = blocks(owner, pid)
    assert after[:len(before)] == before
    assert [b["html"] for b in after[len(before):]] == ["追加一。", "追加二。"]
    assert [b["id"] for b in after[len(before):]] == result["block_ids"]
    post(owner, "mcp-review", id=result["activityId"], decision="undo")
    assert blocks(owner, pid) == before


def test_markdown_73_lines_have_only_39_content_blocks(server):
    app, owner, _ = server
    call = Remote(app, owner, {"all": True, "rights": RIGHTS}).tool
    lines = ["# 样例", "## 测试", "- A", "- B", "正文"]
    for i in range(34):
        lines.extend(["", f"段落 {i}"])
    assert len(lines) == 73
    pid = call("create_page", title="分段", markdown="\n".join(lines))["id"]
    result = call("get_page", page_id=pid)
    assert result["total_blocks"] == 39
    assert all(b["text"] for b in result["blocks"])


def test_markdown_transport_matches_local_blocks(server):
    # Run once through the live HTTP transport per backend. This includes
    # rendering edge cases that a count-only blank-line test would miss.
    app, owner, _ = server
    call = Remote(app, owner, {"rights": RIGHTS, "all": True}).tool
    examples = {
        "empty": "",
        "only_blanks": "\n\n   \n\t \t\r\n  ",
        "leading_trailing_blanks": "\n\n第一段\n\n\n第二段\n\n",
        "crlf_mixed_blanks": "\r\n  \r\n第一行\r\n第二行\r\n   \r\n\t\n第三行\r\n",
        "soft_break_inline": "含 **粗体** 和 `code`\n第二行 *斜体* 和 [链接](https://example.com)",
        "hard_breaks": "两空格  \n多空格    \r\n反斜杠\\\n双反斜杠\\\\\n混合\\  \n尾行\\",
        "indented_depth": "  缩进1\n  缩进2\n父级\n\t子级",
        "headings_after_para": "段落\n# 一级\n## 二级\n### 三级\n###### 六级\n#非标题\n续行",
        "lists_todos_after_para": "段落\n- 无序1\n* 无序2\n+ 无序3\n1. 有序1\n2) 有序2\n- [ ] 待办\n- [x] 已完\n[X] 简写",
        "quote_callout_after_para": "段落\n> 引用1\n> 💡 提示\n> [!NOTE]\n后段",
        "dividers_after_para": "段1\n---\n段2\n***\n段3\n___\n段4\n---  \n段5",
        "table_after_para": "前段\n| A | B |\n| --- | :---: |\n| **1** | 2 |\n后段",
        "fences_backtick_and_tilde": "前段\n```py\n\n  def f():\n    \n\treturn 1\n\n```\n中段\n~~~sh\r\n\r\n  echo 1\r\n   \r\n~~~\n后段",
        "nested_and_unclosed_fences": "````md\n```py\n\nprint(1)\n```\n````\n\n```\n~~~\n\nkeep\n~~~\n```\n\n~~~txt\nunclosed\n\nline2",
        "standalone_and_inline_images": "前文\n![封面](https://example.com/a.png)\n![](https://example.com/b.png)\n![本地](/api/assets/abc)\n行内 ![图标](https://example.com/i.png) 文本\n同行续句",
        "unsafe_urls_and_html": "前文\n![xss](javascript:alert(1))\n![data](data:image/svg+xml,<svg/onload=alert(1)>)\n![file](file:///example.ext)\n<img onerror=\"a\">\n<script>bad()</script> [x](javascript:alert(1))",
        "inline_triple_backticks": "```inline```\n续行",
    }
    ids = {k: call("create_page", title=k, markdown=v)["id"] for k, v in examples.items()}
    stored = post(owner, "sync")["doc"]["pages"]

    def without_ids(items):
        return [{k: v for k, v in block.items() if k != "id"} for block in items]

    for label, content in examples.items():
        expected = api.make_page(title=label, markdown=content)["blocks"]
        assert without_ids(stored[ids[label]]["blocks"]) == without_ids(expected), label


def test_markdown_readback_preserves_paragraphs_and_nested_fences(server):
    app, owner, _ = server
    call = Remote(app, owner, {"rights": RIGHTS, "all": True}).tool
    source = "First.\nNext line.\n\nSecond.\n\n[x](https://example.invalid/x)\n\n~~~~md\n```py\n\nx\n```\n~~~~"
    first = call("create_page", title="Original", markdown=source)["id"]
    result = call("get_page", page_id=first)
    assert [b["type"] for b in result["blocks"]] == ["text", "text", "text", "code"]
    assert "First.\nNext line.\n\nSecond." in result["markdown"]
    assert "[x](https://example.invalid/x)" in result["markdown"]
    second = call("create_page", title="Copy", markdown=result["markdown"])["id"]

    def content(pid):
        return [(b["type"], b["html"], b.get("language")) for b in blocks(owner, pid)]

    assert content(second) == content(first)


@pytest.mark.parametrize("kind", ["oauth", "pat"])
def test_default_versioned_public_batch_and_two_writers(server, kind):
    app, owner, _ = server
    pid, _, ids = new_note(owner)
    post(owner, "link", page=pid, role=1)
    spec = dict(rights=RIGHTS, pages=[pid], children=True)
    if kind == "oauth":
        a, b = (Remote(app, owner, spec).tool for _ in range(2))
        fail = dict(failed=True)
    else:
        a, b = (connect(app, owner, **spec) for _ in range(2))
        fail = dict(status=409)
    rev = a("get_page", page_id=pid)["revision"]
    assert b("get_page", page_id=pid)["revision"] == rev
    ops = [
        {"tool": "edit_block", "arguments": {"page_id": pid, "block_id": ids[0], "text": "A"}},
        {"tool": "create_page", "arguments": {"parent_id": pid, "title": "Nested template"}},
        {"tool": "create_database", "arguments": {"page_id": {"$from": "1.id"}, "title": "Gallery"}},
        {"tool": "update_view", "arguments": {"database_id": {"$from": "2.database_id"},
            "view_id": {"$from": "2.view_id"}, "name": "Grid", "layout": "gallery"}},
    ]
    args = dict(operations=ops, if_revision=rev, request_id="template-one")
    preview = a("batch", dry_run=True, **args)
    assert preview["audience"] == "public" and not preview["requiresApproval"]
    assert post(owner, "sync")["rev"] == rev
    saved = a("batch", **args)
    assert saved["revision"] == rev + 1 and not saved.get("pending")
    assert a("batch", **args)["replayed"]
    assert activity(owner, saved["activityId"])["status"] == "applied"
    request = dict(page_id=pid, block_id=ids[0], text="B", if_revision=rev)
    conflict = b("edit_block", **request, **fail)
    assert conflict["code"] == "revision_conflict" and conflict["revision"] == rev + 1
    latest = b("get_page", page_id=pid)
    assert latest["blocks"][0]["text"] == "A"
    request.update(if_revision=latest["revision"], text=latest["blocks"][0]["text"] + " + B")
    assert b("edit_block", **request)["revision"] == rev + 2
    assert blocks(owner, pid)[0]["html"] == "A + B"
    assert not any(r["status"] == "pending" for r in post(owner, "mcp-connections")["activity"])


def test_approving_newer_plan_retires_old_preview_and_stale_receipt(server):
    app, owner, _ = server
    pid, _, _ = new_note(owner)
    call = Remote(app, owner, dict(rights=RIGHTS, pages=[pid], approval="ask")).tool
    rev = call("workspace_info")["revision"]
    args = dict(operations=[{"tool": "append_markdown", "arguments": {"page_id": pid, "markdown": "Old"}}],
                if_revision=rev, request_id="old-template")
    old = call("batch", **args)["approvalId"]
    current = call("append_markdown", page_id=pid, markdown="Complete", if_revision=rev)["approvalId"]
    assert activity(owner, old)["status"] == "pending"
    post(owner, "mcp-review", id=current, decision="approve")
    row = activity(owner, old)
    assert row["status"] == "stale" and not row["targets"] and not row["details"]
    assert call("batch", failed=True, **args)["status"] == 409
    post(owner, "mcp-review", 409, id=old, decision="approve")
    assert "Old" not in str(blocks(owner, pid))
    call("append_markdown", page_id=pid, markdown="Next", if_revision=rev + 1)
    assert activity(owner, old)["status"] == "stale"


def test_version_change_releases_full_manual_queue(server):
    app, owner, _ = server
    pid, _, _ = new_note(owner)
    spec = dict(rights=RIGHTS, pages=[pid])
    manual = Remote(app, owner, dict(spec, approval="ask")).tool
    direct = Remote(app, owner, spec).tool
    rev = direct("workspace_info")["revision"]
    for i in range(30):
        assert manual("append_markdown", page_id=pid, markdown=str(i), if_revision=rev)["pending"]
    direct("append_markdown", page_id=pid, markdown="Fresh", if_revision=rev)
    assert manual("append_markdown", page_id=pid, markdown="Next", if_revision=rev + 1)["pending"]
    states = [row["status"] for row in post(owner, "mcp-connections")["activity"]]
    assert states.count("pending") == 1 and states.count("stale") == 30
