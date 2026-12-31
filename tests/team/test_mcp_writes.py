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


def column_subtree(app, owner, nested):
    """Older imported layouts can start a new column with an indented block."""
    note = api.make_page("混合布局")
    pid = note["id"]
    source = api.make_page("原文 · v1", locked=True)
    source["blocks"] = [api.make_block("text", "原文段落", id="scpara" + "3" * 64)]
    commit(owner, post(owner, "sync"), {pid: note, source["id"]: source})
    remote = Remote(app, owner, dict(pages=[pid, source["id"]], rights=RIGHTS, approval="trusted"))
    asset = remote.tool("upload_attachment", page_id=pid, mime="text/plain", base64="bm90ZQ==")
    remote.tool("attach_asset", page_id=pid, asset_id=asset["asset_id"], filename="摘录.txt",
                if_revision=remote.tool("get_page", page_id=pid)["revision"])
    state = post(owner, "sync")
    page = state["doc"]["pages"][pid]
    attachment = page["blocks"][-1]

    def slot(side):
        lane = dict(columns="outer", side=side, columnWidths=[3, 2], columnCount=2)
        if nested:
            lane.update(side=0, columnPath=[dict(id="inner", side=side, widths=[4, 5])])
        return lane

    sid = source["id"]
    link = f'#/{sid}?block={source["blocks"][0]["id"]}'
    citation = f'<a href="{link}" class="mention" data-ref="{sid}">原文 · v1</a> · 第 1 段'
    attachment.update(depth=2, **slot(1))
    rows = [
        api.make_block("text", "本栏", **slot(0)),
        api.make_block("toggle", "折叠组", id="parent", **slot(0)),
        api.make_block("bullet", "子项", id="child", depth=1, **slot(0)),
        api.make_block("text", citation, depth=1, **slot(1)),
        attachment,
        api.make_block("text", "另一栏", **slot(1)),
    ]
    if nested:
        rows.append(api.make_block("text", "外层另一栏", columns="outer", side=1, columnWidths=[3, 2]))
    page["blocks"] = rows + [api.make_block("text", "末尾", id="end")]
    commit(owner, state, {pid: page})
    return remote, pid, source, asset["asset_id"]


def assert_column_edit(rows, before, deleting, depth=0):
    if deleting:
        assert rows == before[:1] + before[3:]
    else:
        assert rows[:3] + rows[5:] == before
        assert [b["html"] for b in rows[3:5]] == ["新列表", "新子项"]
        assert [b.get("depth", 0) for b in rows[3:5]] == [depth, depth + 1]
        for key in ("columns", "side", "columnWidths", "columnCount", "columnPath"):
            assert all(b.get(key) == before[1].get(key) for b in rows[3:5])


@pytest.mark.parametrize("nested", [False, True])
@pytest.mark.parametrize("deleting", [False, True])
def test_mcp_column_subtree(server, nested, deleting):
    app, owner, _ = server
    remote, pid, source, asset = column_subtree(app, owner, nested)
    op = "remove_block" if deleting else "append_markdown"
    args = dict(block_id="parent") if deleting else dict(after_block_id="parent", markdown="- 新列表\n  - 新子项")
    args.update(page_id=pid, if_revision=remote.tool("get_page", page_id=pid)["revision"])
    remote.tool(op, dry_run=True, **args)
    # Another editor modifies the neighbouring lane between preview and apply.
    state = post(owner, "sync")
    page = state["doc"]["pages"][pid]
    page["blocks"][5]["html"] = "协作者的更改"
    commit(owner, state, {pid: page})
    assert remote.tool(op, failed=True, **args)["status"] == 409
    before = page["blocks"]
    assert blocks(owner, pid) == before
    for key in ("apply", "redo"):
        args.update(if_revision=remote.tool("get_page", page_id=pid)["revision"], request_id=key)
        receipt = remote.tool(op, **args)
        if deleting:
            assert receipt["removed_blocks"] == 2
        assert_column_edit(blocks(owner, pid), before, deleting)
        assert owner.get("/api/assets/" + asset).content == b"note"
        assert post(owner, "sync")["doc"]["pages"][source["id"]] == source
        post(owner, "mcp-review", id=receipt["activityId"], decision="undo")
        assert remote.tool(op, **args)["replayed"]
        assert blocks(owner, pid) == before
    if not deleting:
        args.update(after_block_id="child", request_id="child-sibling",
                    if_revision=remote.tool("get_page", page_id=pid)["revision"])
        remote.tool(op, **args)
        assert_column_edit(blocks(owner, pid), before, False, depth=1)
        state = post(owner, "sync")
        page = state["doc"]["pages"][pid]
        page["blocks"][2]["depth"] = 8
        commit(owner, state, {pid: page})
        args.update(request_id="too-deep", if_revision=remote.tool("get_page", page_id=pid)["revision"])
        assert remote.tool(op, failed=True, **args)["status"] == 422
        assert blocks(owner, pid) == page["blocks"]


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


@pytest.mark.parametrize("move", [True, False])
def test_neon_removing_a_lane_promotes_nested_columns(server, move):
    app, owner, _ = server
    page = api.make_page("Parent")
    pid = page["id"]
    child = api.make_page("Child", pid)
    left = api.make_block("page", page=child["id"]) if move else api.make_block("text", "Left")
    page["blocks"] = [dict(left, columns="outer", side=0)]
    for i in (0, 1):
        page["blocks"].append(dict(api.make_block("text", str(i)), columns="outer", side=1,
                                   columnPath=[dict(id="inside", side=i, widths=[2, 3])]))
    commit(owner, post(owner, "sync"), {pid: page, child["id"]: child})
    remote = Remote(app, owner, dict(all=True, rights=RIGHTS, approval="trusted"))
    target = child["id"] if move else pid
    rev = remote.tool("get_page", page_id=target)["revision"]
    if move:
        remote.tool("update_page", page_id=target, parent_id="", if_revision=rev)
    else:
        remote.tool("remove_block", page_id=pid, block_id=left["id"], if_revision=rev)
    assert [(b["columns"], b["side"], b["columnWidths"]) for b in blocks(owner, pid)] == [
        ("inside", 0, [2, 3]), ("inside", 1, [2, 3])]


def test_mcp_excludes_database_templates_from_options_grants_and_page_tools(server):
    app, owner, _ = server
    host = api.make_page("Projects")
    did = "dbtpl" + "1" * 11
    tpl = api.make_page("Template Row", host["id"])
    tpl.update(db=did, template=True, blocks=[api.make_block("text", "Template steps")])
    rec = api.make_page("Real Row", host["id"])
    rec.update(db=did, num=1, blocks=[api.make_block("text", "Real content")])
    host["blocks"] = [
        api.make_block("text", "Intro"),
        dict(api.make_block("database", ""), db=did, views=[dict(
            id="v1", name="Table", layout="table", sorts=[], filters=[], hidden=[], widths={}, wrap={}, calc={},
        )]),
    ]
    db = dict(
        id=did, page=host["id"], title="Projects DB", order=[rec["id"]], seq=1,
        templates=[tpl["id"]], columns=[dict(id="title", type="title", name="Name", width=280, options=[])],
    )
    commit(owner, post(owner, "sync"), {host["id"]: host, tpl["id"]: tpl, rec["id"]: rec}, {did: db})

    options = post(owner, "mcp-options")["items"]
    page_ids = {item["id"] for item in options if item["kind"] == "pages"}
    assert host["id"] in page_ids and rec["id"] in page_ids and tpl["id"] not in page_ids

    post(owner, "api-create", 403, name="tpl-only", grant=dict(
        pages=[tpl["id"]], dbs=[], all=False, children=False, approval="trusted", rights=RIGHTS,
    ))

    db_only = Remote(app, owner, dict(dbs=[did], pages=[], all=False, children=False, approval="trusted", rights=RIGHTS))
    info = db_only.tool("workspace_info")
    assert info["homepage"] != tpl["id"] and info["page_count"] == 0 and info["record_count"] == 1

    full = Remote(app, owner, dict(all=True, rights=RIGHTS, approval="trusted"))
    rev = full.tool("workspace_info")["revision"]
    assert full.tool("get_page", failed=True, page_id=tpl["id"])["status"] == 404
    assert full.tool("update_page", failed=True, page_id=tpl["id"], title="Renamed", if_revision=rev)["status"] == 404
    assert full.tool("trash_page", failed=True, page_id=tpl["id"], if_revision=rev)["status"] == 404
    assert full.tool("create_page", failed=True, parent_id=tpl["id"], title="Under tpl", if_revision=rev)["status"] == 404
    state = post(owner, "sync")
    assert not state["doc"]["pages"][tpl["id"]].get("trash")
    assert state["doc"]["pages"][tpl["id"]]["title"] == "Template Row"

    # Deleting a host page containing a database with templates still succeeds cleanly.
    full.tool("trash_page", page_id=host["id"], if_revision=rev)
    assert post(owner, "sync")["doc"]["pages"][host["id"]].get("trash")


def record_fixture(owner):
    host = api.make_page("Projects")
    did = "projects"
    host["blocks"] = [
        api.make_block(
            "database",
            db=did,
            views=[
                {
                    "id": "source",
                    "name": "Table",
                    "layout": "table",
                    "sorts": [],
                    "filters": [],
                    "hidden": [],
                    "widths": {},
                    "wrap": {},
                    "calc": {},
                }
            ],
        )
    ]
    rows = [api.make_page(str(i), host["id"], db=did, num=i) for i in range(1, 4)]
    template = api.make_page("Template", host["id"], db=did, template=True)
    db = {
        "id": did,
        "page": host["id"],
        "title": "Projects",
        "order": [p["id"] for p in rows],
        "seq": 3,
        "templates": [template["id"]],
        "columns": [
            {"id": "title", "name": "Name", "type": "title", "width": 280, "options": []},
            {"id": "people", "name": "Owners", "type": "person", "width": 150, "options": []},
            {
                "id": "a",
                "name": "Next",
                "type": "relation",
                "target": did,
                "mirror": "b",
                "width": 150,
                "options": [],
            },
            {
                "id": "b",
                "name": "Prev",
                "type": "relation",
                "target": did,
                "mirror": "a",
                "single": True,
                "width": 150,
                "options": [],
            },
        ],
    }
    commit(owner, post(owner, "sync"), {p["id"]: p for p in [host, template, *rows]}, {did: db})
    return host["id"], did, template["id"], db["order"]


def writer(app, client, **scope):
    call = Remote(app, client, dict(rights=RIGHTS, approval="trusted", **(scope or {"all": True}))).tool

    def write(tool, **kw):
        return call(tool, if_revision=call("workspace_info")["revision"], **kw)

    return write


def test_record_mirror_self_template_and_restore(server):
    app, owner, _ = server
    _, did, template, (a, b, target) = record_fixture(owner)
    write = writer(app, owner)
    assert write("update_record", page_id=a, properties={"Next": [a]})["properties"]["Prev"] == [a]
    write("update_record", page_id=a, properties={"Next": []})
    assert not post(owner, "sync")["doc"]["pages"][a]["props"].get("b")
    write("update_record", page_id=a, properties={"Next": [target, target]})
    for dest in [target, template]:
        for tool, kw in [
            ("create_record", {"database_id": did, "title": "Rejected"}),
            ("update_record", {"page_id": b}),
        ]:
            assert write(tool, **kw, properties={"Next": [dest]}, failed=True)["status"] in (404, 422)
    state = post(owner, "sync")["doc"]
    assert len(state["dbs"][did]["order"]) == 3
    assert state["pages"][target]["props"]["b"] == [a]
    assert not state["pages"][template]["props"]
    write("trash_page", page_id=a)
    write("update_record", page_id=b, properties={"Next": [target]})
    write("restore_page", page_id=a)
    stored = post(owner, "sync")["doc"]["pages"]
    assert not stored[a]["props"].get("a")
    assert stored[b]["props"]["a"] == [target] and stored[target]["props"]["b"] == [b]


def test_person_values_and_content_role_preserve_real_locks(server):
    app, owner, _ = server
    peer = add(app, owner, "recordeditor")
    uid = post(peer, "me")["user"]["id"]
    host, did, _, (pid, *_) = record_fixture(owner)
    post(owner, "grant", page=host, target=uid, role=3)
    write = writer(app, peer, pages=[host], children=True)
    assert post(peer, "sync")["doc"]["pages"][host]["locked"]
    write("append_markdown", page_id=pid, markdown="Editable record")
    assert write("append_markdown", page_id=host, markdown="No", failed=True)["status"] == 423
    rec = write("create_record", database_id=did, title="Assigned", properties={"Owners": [uid, uid]})
    assert rec["properties"]["Owners"] == [uid]
    for value, expected in [(None, None), (uid, [uid]), ([uid, uid], [uid])]:
        out = write("update_record", page_id=rec["id"], properties={"Owners": value})
        assert out["properties"]["Owners"] == expected
    assert write("update_record", page_id=pid, properties={"Owners": [123]}, failed=True)["status"] == 422
    state = post(owner, "sync")
    commit(owner, state, {host: dict(state["doc"]["pages"][host], locked=True)})
    assert write("create_record", database_id=did, title="No", failed=True)["status"] == 423
    assert write("update_record", page_id=pid, title="No", failed=True)["status"] == 423


def test_linked_views_on_locked_database(server):
    app, owner, _ = server
    _, did, _, _ = record_fixture(owner)
    pid, _, _ = new_note(owner)
    state = post(owner, "sync")
    commit(owner, state, dbs={did: dict(state["doc"]["dbs"][did], locked=True)})
    write = writer(app, owner)
    assert write("create_view", database_id=did, name="No", layout="table", failed=True)["status"] == 423
    linked = write("link_database", page_id=pid, database_id=did, name="Linked", layout="table")
    kw = {"database_id": did, "page_id": pid, "block_id": linked["block_id"]}
    added = write("create_view", **kw, name="Second", layout="list")
    write("update_view", **kw, view_id=added["view_id"], name="Renamed")
    state = post(owner, "sync")
    assert state["doc"]["pages"][pid]["blocks"][-1]["views"][1]["name"] == "Renamed"
    commit(owner, state, {pid: dict(state["doc"]["pages"][pid], locked=True)})
    assert write("update_view", **kw, view_id=added["view_id"], name="No", failed=True)["status"] == 423


def test_restore_removed_child_in_parent(server):
    app, owner, _ = server
    p = api.make_page("Parent")
    child = api.make_page("Child", p["id"])
    p["blocks"] = [
        api.make_block("text", "First"),
        api.make_block("toggle", "Group"),
        api.make_block("page", page=child["id"], depth=1),
        api.make_block("text", "Last"),
    ]
    commit(owner, post(owner, "sync"), {p["id"]: p, child["id"]: child})
    write = writer(app, owner)
    write("remove_block", page_id=p["id"], block_id=p["blocks"][1]["id"])
    assert post(owner, "sync")["doc"]["pages"][child["id"]]["removedAt"] == 1
    write("restore_page", page_id=child["id"])
    pages_now = post(owner, "sync")["doc"]["pages"]
    assert not {"trash", "removedAt", "removedSlot"}.intersection(pages_now[child["id"]])
    first, link, last = pages_now[p["id"]]["blocks"]
    assert link["page"] == child["id"] and link["type"] == "page"
    assert first["html"] == "First" and last["html"] == "Last"


def test_replace_only_editable_spans_and_change_block_type(server):
    app, owner, _ = server
    p = api.make_page("Fields")
    protected = (
        '<span data-bl-equation="1">Bob</span><span data-person="member">@Bob</span>'
        '<span contenteditable="false"><span>Bob</span>Bob</span>'
        f'<a data-ref="{p["id"]}" href="#/{p["id"]}">Bob</a>'
    )
    b = api.make_block("text", protected + "<strong>Bob &amp; Alice</strong>")
    special = api.make_block("callout", "AI", aiSpec={"prompt": "keep"})
    converted = [
        api.make_block(kind, "value", **fields)
        for kind, fields in [
            ("todo", {"checked": True}),
            ("toggle", {"closed": True}),
            ("code", {"language": "python"}),
            ("callout", {"emoji": "⭐"}),
        ]
    ]
    p["blocks"] = [b, special, *converted]
    commit(owner, post(owner, "sync"), {p["id"]: p})
    write = writer(app, owner)
    assert write("replace_text", page_id=p["id"], old="Bob", new="Robert")["replacements"] == 1
    assert (
        write("replace_text", page_id=p["id"], old="Bob", new="B", block_id=b["id"], failed=True)["status"] == 404
    )
    assert write("edit_block", page_id=p["id"], block_id=special["id"], type="text", failed=True)["status"] == 422
    for item in converted:
        write("edit_block", page_id=p["id"], block_id=item["id"], type="text")
    stored = blocks(owner, p["id"])
    assert stored[0]["html"] == protected + "<strong>Robert &amp; Alice</strong>"
    assert stored[1] == special
    assert all(
        row["type"] == "text" and not {"emoji", "language", "checked", "closed"}.intersection(row)
        for row in stored[2:]
    )


def test_table_markdown_escaped_cells_round_trip(server):
    app, owner, _ = server
    call = Remote(app, owner, {"all": True, "rights": RIGHTS, "approval": "trusted"}).tool
    md = "| A | B |\n| --- | --- |\n" + r"| `string \| number` | 第一行<br>第二行 |" + "\n" + r"| \\ | \<br> |"
    first = call("create_page", title="Table", markdown=md)["id"]
    exported = call("get_page", page_id=first, format="markdown")["markdown"]
    assert api.markdown_blocks(exported)[0]["cells"] == blocks(owner, first)[0]["cells"]
    assert api.block_md({}, blocks(owner, first)[0]) == exported
    second = call("create_page", title="Copy", markdown=exported)["id"]
    for pid in [first, second]:
        assert blocks(owner, pid)[0]["cells"] == [
            ["A", "B"],
            ["<code>string | number</code>", "第一行<br>第二行"],
            ["\\", "&lt;br&gt;"],
        ]


def test_replace_text_does_not_count_redacted_mentions(server):
    app, owner, _ = server
    pid, other, _ = new_note(owner)
    state = post(owner, "sync")
    page = state["doc"]["pages"][pid]
    mention = f'<a href="#/{other}" class="mention" data-ref="{other}">Private</a>'
    page["blocks"] = [api.make_block("text", mention + "无权限的页面")]
    commit(owner, state, {pid: page})
    write = writer(app, owner, pages=[pid])
    assert write("replace_text", page_id=pid, old="无权限的页面", new="正文")["replacements"] == 1
    assert blocks(owner, pid)[0]["html"] == mention + "正文"


def test_restore_slot_prefers_surviving_siblings_and_respects_parent_lock(server):
    app, owner, _ = server
    parent = api.make_page("Parent", locked=True)
    group = api.make_block("toggle", "Group")
    sibling = api.make_block("text", "After", depth=1)
    parent["blocks"] = [group, sibling]
    slot = {"parent": group["id"], "id": "restored", "depth": 1, "next": sibling["id"]}
    child = api.make_page("Nested", parent["id"], trash=api.timestamp(), removedAt=0, removedSlot=slot)
    commit(owner, post(owner, "sync"), {parent["id"]: parent, child["id"]: child})
    write = writer(app, owner)
    assert write("restore_page", page_id=child["id"], failed=True)["status"] == 423
    state = post(owner, "sync")
    assert state["doc"]["pages"][child["id"]]["trash"]
    parent["locked"] = False
    commit(owner, state, {parent["id"]: parent})
    write("restore_page", page_id=child["id"])
    state = post(owner, "sync")["doc"]["pages"]
    first, restored, last = state[parent["id"]]["blocks"]
    assert first == group and last == sibling
    assert restored["depth"] == 1 and restored["page"] == child["id"] and restored["id"] == "restored"
    assert "removedSlot" not in state[child["id"]]


def test_create_record_checks_single_mirror_in_another_database(server):
    app, owner, _ = server
    host, did, _, _ = record_fixture(owner)
    state = post(owner, "sync")
    parent, db = state["doc"]["pages"][host], state["doc"]["dbs"][did]
    target_db = "targets"
    target = api.make_page("Destination", host, db=target_db, num=1)
    parent["blocks"].append(api.make_block("database", db=target_db, views=parent["blocks"][0]["views"]))
    db["columns"][2]["target"] = target_db
    back = db["columns"].pop()
    dest = {
        **db,
        "id": target_db,
        "title": "Targets",
        "seq": 1,
        "order": [target["id"]],
        "columns": [db["columns"][0], back],
        "templates": [],
    }
    commit(owner, state, {host: parent, target["id"]: target}, {did: db, target_db: dest})
    write = writer(app, owner)
    kw = {"database_id": did, "title": "Source", "properties": {"Next": [target["id"]]}}
    source = write("create_record", **kw)
    assert write("create_record", **kw, failed=True)["status"] == 422
    assert (
        write("update_record", page_id=db["order"][0], properties=kw["properties"], failed=True)["status"] == 422
    )
    assert post(owner, "sync")["doc"]["pages"][target["id"]]["props"]["b"] == [source["id"]]


def test_rich_table_survives_markdown_tool_round_trip(server):
    app, owner, _ = server
    p = api.make_page("Rich table")
    cells = [
        ["Format", "Code"],
        ["<strong>第一行<br>第二行</strong>", "<code>a`b</code>"],
        ["<em>甲<br>乙</em>", "<code>`a | b`</code>"],
    ]
    p["blocks"] = [api.make_block("table", cells=cells, widths=[160, 160], header=True)]
    commit(owner, post(owner, "sync"), {p["id"]: p})
    call = Remote(app, owner, {"all": True, "rights": RIGHTS, "approval": "trusted"}).tool
    markdown = call("get_page", page_id=p["id"], format="markdown")["markdown"]
    assert api.block_md({}, p["blocks"][0]) == markdown
    assert api.markdown_blocks(markdown)[0]["cells"] == cells
    copied = call("create_page", title="Copy", markdown=markdown)["id"]
    assert blocks(owner, copied)[0]["cells"] == cells


@pytest.mark.parametrize("linked", [False, True])
@pytest.mark.parametrize("change", ["Priority", ""])
def test_update_view_reconciles_subgroup(server, linked, change):
    app, owner, _ = server
    host, did, _, _ = record_fixture(owner)
    write = writer(app, owner)
    target = {"database_id": did, "view_id": "source"}
    if linked:
        host, _, _ = new_note(owner)
        result = write("link_database", database_id=did, page_id=host, name="Link", layout="table")
        target.update(page_id=host, block_id=result["block_id"], view_id=result["view_id"])

    def view_on(page):
        return next(b for b in page["blocks"] if b["type"] == "database")["views"][0]

    state = post(owner, "sync")
    db, parent = state["doc"]["dbs"][did], state["doc"]["pages"][host]
    for key in ("status", "priority", "category"):
        db["columns"].append({"id": key, "name": key.title(), "type": "select", "options": [], "width": 140})
    view_on(parent).update(group="status", subGroup="priority", collapsed=["old"])
    commit(owner, state, {host: parent}, {did: db})
    # A distinct primary group still permits an existing subgroup.
    write("update_view", **target, group_by="category")
    preview = post(owner, "sync")["doc"]
    assert view_on(preview["pages"][host])["subGroup"] == "priority"
    for key in (change, "status"):
        result = write("update_view", **target, group_by=key)
        view = view_on(post(owner, "sync")["doc"]["pages"][host])
        assert view.get("group", "") == key.lower()
        assert "subGroup" not in view and "subGroup" not in result["view"]
        projected = api.configure_view(preview, {**target, "group_by": key}, create=False)
        assert projected["view"] == view
        assert not view.get("collapsed")
