"""Same dashboard, via real MCP HTTP and a scripted in-app assistant. No network resources required."""

import copy

import pytest
from conftest import commit, post, request
from test_agent_graph import Script, call
from test_mcp_writes import RIGHTS, assert_column_edit, blocks, column_subtree, new_note
from test_remote_mcp import Remote

import notebook_api as api


def setup_menu(app, owner):
    pid, other, ids = new_note(owner)
    state = post(owner, "sync")
    p = state["doc"]["pages"][pid]
    image = api.make_block(
        "image", media={"url": "https://images.example/tea.png", "name": "Tea"}
    )
    p["blocks"].extend(
        [
            image,
            api.make_block("toggle", "展开"),
            api.make_block("text", "子项", depth=1),
        ]
    )
    commit(owner, state, {pid: p})
    remote = Remote(app, owner, dict(pages=[pid], children=True, rights=RIGHTS))
    table = remote.tool(
        "create_database",
        title="菜单",
        page_id=pid,
        columns=[{"name": "常做", "type": "check"}],
    )
    return remote, pid, other, ids, image, table


def design_args(pid, ids, image, table):
    return dict(
        page_id=pid,
        full=True,
        font="serif",
        cover_block_id=image["id"],
        cover_position=62,
        blocks=[
            dict(block_id=ids[0], type="h2", color="brown", background=True),
            dict(block_id=image["id"], width=64, align="right"),
            dict(
                block_id=table["block_id"],
                hide_title=True,
                display=dict(
                    card_ratio="16:9", card_size="small", fit=True, presentation=True
                ),
            ),
        ],
        columns=[
            dict(lanes=[ids[:2], ids[2:], [image["id"]]], widths=[38, 42, 20]),
            dict(lanes=[[ids[0]], [ids[1]]], widths=[1, 2], nested=True),
        ],
    )


def check_design(page, image, ids):
    assert page["cover"] == image["media"] and page["position"] == 62 and page["full"]
    assert page["font"] == "serif"
    blocks = page["blocks"]
    assert [b["id"] for b in blocks[:4]] == ids
    assert [b["side"] for b in blocks[:5]] == [0, 0, 1, 1, 2]
    assert blocks[0]["columnWidths"] == [38, 42, 20]
    assert (
        blocks[0]["columnPath"][0]["side"] == 0
        and blocks[1]["columnPath"][0]["side"] == 1
    )
    assert blocks[0]["columnPath"][0]["id"] == blocks[1]["columnPath"][0]["id"]
    assert (
        blocks[0]["bg"]
        and blocks[0]["color"] == "brown"
        and blocks[0]["html"] == "First"
    )
    assert blocks[4]["align"] == "right" and blocks[4]["width"] == 64
    assert blocks[7]["hideTitle"] and blocks[7]["views"][0]["cardRatio"] == "16:9"


def test_menu_mcp_is_atomic_scoped_and_undoable(server):
    app, owner, _ = server
    remote, pid, other, ids, image, db = setup_menu(app, owner)
    before = post(owner, "sync")
    design = design_args(pid, ids, image, db)
    ops = [
        dict(tool="format_page", arguments=design),
        dict(
            tool="set_widget",
            arguments=dict(page_id=pid, kind="calendar", tone="sage", height=210),
        ),
        dict(tool="set_widget", arguments=dict(page_id=pid, kind="clock")),
        dict(
            tool="link_database",
            arguments=dict(
                page_id=pid,
                database_id=db["database_id"],
                name="收藏",
                layout="gallery",
                peek="center",
                filters=[dict(property="常做", op="checked")],
                presentation=True,
                card_ratio="4:3",
                card_size="large",
                preview="cover",
                focus_y=35,
                show_card_add=False,
                show_new=False,
                hide_title=True,
            ),
        ),
    ]
    payload = dict(operations=ops, if_revision=before["rev"], request_id="design-cafe")
    assert not remote.tool("batch", dry_run=True, **payload)["requiresApproval"]
    assert post(owner, "sync")["doc"] == before["doc"]
    broken = copy.deepcopy(ops)
    broken[3]["arguments"]["page_id"] = other
    assert remote.tool(
        "batch", failed=True, operations=broken, if_revision=before["rev"]
    )["status"] in (403, 404)
    assert post(owner, "sync")["doc"] == before["doc"]
    saved = remote.tool("batch", **payload)
    assert saved["revision"] == before["rev"] + 1
    assert remote.tool("batch", **payload)["replayed"]
    page = post(owner, "sync")["doc"]["pages"][pid]
    check_design(page, image, ids)
    assert page["blocks"][-2]["kind"] == "clock"
    last = page["blocks"][-1]
    assert last["linked"] and last["hideTitle"] and last["db"] == db["database_id"]
    assert last["views"][0]["focusY"] == 35 and last["views"][0]["presentation"]
    result = remote.tool("get_page", page_id=pid)
    assert result["has_cover"] and result["full"] and result["cover_position"] == 62
    assert result["blocks"][-1]["views"][0]["cardRatio"] == "4:3"
    post(owner, "mcp-review", id=saved["activityId"], decision="undo")
    assert (
        post(owner, "sync")["doc"]["pages"][pid]["blocks"]
        == before["doc"]["pages"][pid]["blocks"]
    )


def test_menu_link_and_widget_reconfigure(server):
    app, owner, _ = server
    remote, pid, _, ids, image, db = setup_menu(app, owner)
    rev = post(owner, "sync")["rev"]
    ref = remote.tool(
        "link_database",
        page_id=pid,
        database_id=db["database_id"],
        name="首页",
        layout="gallery",
        if_revision=rev,
    )
    edit = dict(
        page_id=pid,
        database_id=db["database_id"],
        block_id=ref["block_id"],
        view_id=ref["view_id"],
        if_revision=rev + 1,
    )
    result = remote.tool(
        "update_view",
        **edit,
        fit=True,
        show_page_icon=False,
        card_ratio="original",
        show_toolbar=False,
        preview="content",
    )
    assert result["view"]["fit"] and not result["view"]["showToolbar"]
    source = remote.tool("list_databases", page_id=pid, include_settings=True)[
        "results"
    ][0]["views"]
    assert len(source) == 1 and "fit" not in source[0]
    block = remote.tool(
        "set_widget",
        page_id=pid,
        kind="embed",
        url="https://widgets.example/test",
        if_revision=rev + 2,
    )
    remote.tool(
        "set_widget",
        page_id=pid,
        kind="clock",
        block_id=block["block_id"],
        if_revision=rev + 3,
    )
    page = remote.tool("get_page", page_id=pid)
    assert page["blocks"][-1]["kind"] == "clock" and "url" not in page["blocks"][-1]
    all_ids = ids + [image["id"]]
    remote.tool(
        "format_page",
        page_id=pid,
        columns=[dict(lanes=[[x] for x in all_ids])],
        if_revision=rev + 4,
    )
    assert remote.tool("get_page", page_id=pid)["blocks"][4]["side"] == 4


def test_layout_invalid_input_and_scope(server):
    app, owner, _ = server
    remote, pid, other, ids, image, db = setup_menu(app, owner)
    before = post(owner, "sync")
    rev = before["rev"]
    for options in [
        dict(columns=[dict(lanes=[ids[1:], ids[:1]])]),
        dict(columns=[dict(lanes=[ids[:1], ids[1:]], widths=[1, 100])]),
        dict(
            columns=[
                dict(left=ids[:1], right=ids[1:]),
                dict(lanes=[ids[:1], ids[1:]], nested=True),
            ]
        ),
        dict(
            columns=[
                dict(
                    lanes=[
                        [image["id"]],
                        [before["doc"]["pages"][pid]["blocks"][5]["id"]],
                    ]
                )
            ]
        ),
        dict(blocks=[dict(block_id=ids[1], width=50)]),
        dict(blocks=[dict(block_id=image["id"], href="javascript:void(0)")]),
        dict(cover_block_id=ids[0]),
        dict(cover_position=10),
        dict(cover_preset=12),
    ]:
        assert (
            remote.tool(
                "format_page", failed=True, page_id=pid, if_revision=rev, **options
            )["status"]
            == 422
        )
    for url in [
        "http://example.org",
        "https://localhost/",
        "https://127.0.0.1",
        "https://a:b@example.org",
        "file:///tmp/index",
    ]:
        assert (
            remote.tool(
                "set_widget",
                failed=True,
                page_id=pid,
                if_revision=rev,
                kind="embed",
                url=url,
            )["status"]
            == 422
        )
    for ratio in ["12:0", "1:1000", "calc(1)", "1/2"]:
        assert (
            remote.tool(
                "update_view",
                failed=True,
                if_revision=rev,
                database_id=db["database_id"],
                view_id=db["view_id"],
                card_ratio=ratio,
            )["status"]
            == 422
        )
    assert remote.tool(
        "format_page", failed=True, page_id=other, if_revision=rev, full=True
    )["status"] in (403, 404)
    assert post(owner, "sync")["doc"] == before["doc"]


def test_layout_chat_review_and_undo(models):
    app, owner, site, _ = models
    _, pid, _, ids, image, db = setup_menu(app, owner)
    before = post(owner, "sync")["doc"]
    site.mock = Script(
        call(
            "propose",
            dict(
                operation="format_page", arguments_json=design_args(pid, ids, image, db)
            ),
        ),
        "预览已生成",
    )
    result = request(
        owner,
        "generate",
        mode="agent",
        wholePage=pid,
        pages=[pid],
        layoutOnly=True,
        prompt="美化整页，保留文字，设置封面并加三栏",
    )[-1]["finished"]
    plan = result["plan"]
    assert not plan.get("automatic") and post(owner, "sync")["doc"] == before
    request(owner, "approve", id=plan["id"])
    check_design(post(owner, "sync")["doc"]["pages"][pid], image, ids)
    request(owner, "undo", id=plan["id"])
    assert (
        post(owner, "sync")["doc"]["pages"][pid]["blocks"]
        == before["pages"][pid]["blocks"]
    )


def test_layout_chat_links_widgets_and_views(models):
    app, owner, site, _ = models
    _, pid, _, _, _, db = setup_menu(app, owner)
    did = db["database_id"]
    ops = [
        (
            "link_database",
            dict(
                page_id=pid,
                database_id=did,
                name="今日",
                layout="gallery",
                fit=True,
                card_ratio="1:1",
                presentation=True,
            ),
        ),
        ("set_widget", dict(page_id=pid, kind="clock")),
        (
            "set_widget",
            dict(page_id=pid, kind="embed", url="https://widgets.example/cafe"),
        ),
    ]
    site.mock = Script(
        *(
            call("propose", dict(operation=k, arguments_json=v), str(i))
            for i, (k, v) in enumerate(ops)
        ),
        "请查看",
    )
    result = request(
        owner,
        "generate",
        mode="agent",
        wholePage=pid,
        pages=[pid],
        dbs=[did],
        prompt="在本页创建关联画廊、时钟和网页组件 https://widgets.example/cafe",
    )[-1]["finished"]
    plan = result["plan"]
    assert [op["tool"] for op in plan["operations"]] == [k for k, _ in ops]
    request(owner, "approve", id=plan["id"])
    tail = post(owner, "sync")["doc"]["pages"][pid]["blocks"][-3:]
    assert (
        tail[0]["linked"]
        and tail[0]["views"][0]["fit"]
        and [x["kind"] for x in tail[1:]] == ["clock", "embed"]
    )


@pytest.mark.parametrize("nested", [False, True])
def test_explicit_column_edits_preserve_complete_groups(nested):
    from team.core import Problem
    from team.page_design import edit_blocks

    def row(name, side, depth=0):
        slot = dict(columns="outer", side=side)
        if nested:
            slot.update(side=0, columnPath=[dict(id="inner", side=side, widths=[3, 2])])
        return api.make_block("bullet", name, id=name, depth=depth, **slot)

    group = [row("left", 0), row("parent", 0), row("child", 0, 1),
             row("right", 1), row("sub", 1, 1), row("tail", 1)]
    prefix = [api.make_block("text", "开头", columns="outer", side=0)] if nested else []
    suffix = [api.make_block("text", "外栏", columns="outer", side=1)] if nested else []
    outer = prefix + group + suffix
    last = api.make_block("text", "末尾", id="end")
    original = outer + [last]
    note = api.make_page("分栏")
    pid = note["id"]
    doc = {"pages": {pid: note}}

    def apply(action, rows, **options):
        note["blocks"] = copy.deepcopy(original)
        ids = [b["id"] for b in rows]
        args = dict(page_id=pid, action=action, block_ids=ids, **options)
        edit_blocks(doc, args, set(ids) | {"end"})
        return note["blocks"]

    for action in ("before", "after", "replace", "delete"):
        options = {} if action == "delete" else {"markdown": "同栏新段"}
        # The last target owns a child the model did not specify.
        with pytest.raises(Problem, match="栏"):
            apply(action, group[1:4], **options)
        assert note["blocks"] == original
    with pytest.raises(Problem, match="下级区块"):
        apply("delete", group[1:2])
    assert note["blocks"] == original
    for action, index in (("before", 1), ("after", 3), ("replace", 1)):
        result = apply(action, group[1:3], markdown="同栏新段")
        at = len(prefix) + index
        assert result[at]["html"] == "同栏新段" and api.same_block_lane(result[at], group[1])
        expected = group[:1] + group[3:] if action == "replace" else group
        assert result[:at] + result[at + 1:] == prefix + expected + suffix + [last]
    assert apply("delete", group) == prefix + suffix + [last]
    assert apply("delete", outer) == [last]
    assert apply("move_after", outer, anchor_id="end") == [last] + outer


@pytest.mark.parametrize("deleting", [False, True])
def test_layout_chat_column_subtree(models, deleting):
    app, owner, _, _ = models
    remote, pid, source, asset = column_subtree(app, owner, nested=True)
    prompt = "删除层级样例的折叠组" if deleting else "在层级样例的折叠组后插入同栏列表"

    def preview():
        reply = request(owner, "generate", mode="agent", model="quill", wholePage=pid,
                        pages=[pid], prompt=prompt)[-1]["finished"]
        plan = reply["plan"]
        assert [op["tool"] for op in plan["operations"]] == ["edit_blocks"]
        return plan["id"]

    before = blocks(owner, pid)
    pending = preview()
    peer = remote.tool("remove_block", page_id=pid, block_id="parent",
                       if_revision=remote.tool("get_page", page_id=pid)["revision"])
    request(owner, "approve", 409, id=pending)
    assert_column_edit(blocks(owner, pid), before, True)
    post(owner, "mcp-review", id=peer["activityId"], decision="undo")
    assert blocks(owner, pid) == before
    for _ in range(2):
        plan_id = preview()
        assert blocks(owner, pid) == before
        request(owner, "approve", id=plan_id)
        assert_column_edit(blocks(owner, pid), before, deleting)
        assert post(owner, "sync")["doc"]["pages"][source["id"]] == source
        assert owner.get("/api/assets/" + asset).content == b"note"
        request(owner, "undo", id=plan_id)
        request(owner, "approve", 409, id=plan_id)
        assert blocks(owner, pid) == before


def test_menu_native_agent_multi_step_dashboard(models):
    app, owner, _, _ = models
    _, pid, _, _, _, db = setup_menu(app, owner)
    before = post(owner, "sync")["doc"]
    result = request(
        owner,
        "generate",
        mode="agent",
        model="quill",
        wholePage=pid,
        pages=[pid],
        dbs=[db["database_id"]],
        prompt="咖啡手帐分栏演示，放一个菜单关联画廊和时钟，最后排三栏。",
    )[-1]["finished"]
    plan = result["plan"]
    assert [x["tool"] for x in plan["operations"]] == [
        "link_database",
        "set_widget",
        "format_page",
    ]
    assert not plan.get("automatic") and post(owner, "sync")["doc"] == before
    request(owner, "approve", id=plan["id"])
    saved = post(owner, "sync")["doc"]
    blocks = saved["pages"][pid]["blocks"]
    assert [b["side"] for b in blocks[-3:]] == [0, 1, 2]
    assert saved["pages"][pid]["showcase"]
    assert blocks[-2]["views"][0]["showToolbar"] and blocks[-2]["views"][0]["showTabs"]
    assert blocks[-2]["views"][0]["presentation"] and blocks[-1]["kind"] == "clock"
    assert saved["dbs"] == before["dbs"]
    request(owner, "undo", id=plan["id"])
    assert (
        post(owner, "sync")["doc"]["pages"][pid]["blocks"]
        == before["pages"][pid]["blocks"]
    )


def test_menu_block_references_and_removing_a_link(server):
    app, owner, _ = server
    remote, pid, _, _, _, db = setup_menu(app, owner)
    rev = post(owner, "sync")["rev"]
    ops = [
        dict(
            tool="append_markdown", arguments=dict(page_id=pid, markdown="## 杯中四季")
        ),
        dict(
            tool="link_database",
            arguments=dict(
                page_id=pid, database_id=db["database_id"], name="春", layout="gallery"
            ),
        ),
        dict(tool="set_widget", arguments=dict(page_id=pid, kind="calendar")),
        dict(
            tool="format_page",
            arguments=dict(
                page_id=pid,
                columns=[
                    dict(
                        lanes=[
                            [{"$from": "0.block_id"}, {"$from": "1.block_id"}],
                            [{"$from": "2.block_id"}],
                        ],
                        widths=[3, 1],
                    )
                ],
            ),
        ),
    ]
    out = remote.tool("batch", operations=ops, if_revision=rev)
    assert out["results"][0]["block_ids"][0] == out["results"][0]["block_id"]
    link = out["results"][1]["block_id"]
    assert (
        remote.tool(
            "remove_block",
            page_id=pid,
            block_id=db["block_id"],
            if_revision=rev + 1,
            failed=True,
        )["status"]
        == 422
    )
    remote.tool("remove_block", page_id=pid, block_id=link, if_revision=rev + 1)
    assert [x["id"] for x in remote.tool("list_databases", page_id=pid)["results"]] == [
        db["database_id"]
    ]


def test_menu_interactive_hub_and_record_layout(server):
    app, owner, _ = server
    remote, pid, _, ids, _, source = setup_menu(app, owner)
    did = source["database_id"]
    snap = post(owner, "sync")
    toggle = next(b for b in snap["doc"]["pages"][pid]["blocks"] if b["type"] == "toggle")
    hub = {"$from": "0.id"}

    def operation(tool, **args):
        return {"tool": tool, "arguments": args}

    steps = [
        operation("create_page", title="模板数据库", parent_id=pid, under_toggle_id=toggle["id"]),
        operation("format_page", page_id=hub, full=True, showcase=True),
        operation("add_property", database_id=did, column=dict(
            name="类别", type="multi", options=["抹茶", "咖啡"], option_colors=["pink", "yellow"])),
        operation("create_record", database_id=did, title="抹茶牛奶", properties={"类别": ["抹茶"]}),
        operation("format_page", page_id={"$from": "3.id"}, showcase=True, primary_properties=["类别"]),
        operation("link_database", page_id=hub, database_id=did, name="表格", layout="table",
                  column_order=["title", "类别", "常做"], column_widths=[{"property": "类别", "width": 200}]),
        operation("create_view", page_id=hub, block_id={"$from": "5.block_id"}, database_id=did,
                  name="Recipe Gallery", layout="gallery", card_ratio="16:9",
                  filters=[dict(property="常做", op="checked")],
                  presentation=True, show_toolbar=True, show_tabs=True),
    ]
    request_data = dict(operations=steps, if_revision=snap["rev"], request_id="interactive-layout")
    preview = remote.tool("batch", dry_run=True, **request_data)
    assert not preview["requiresApproval"] and post(owner, "sync")["doc"] == snap["doc"]
    result = remote.tool("batch", dry_run=False, **request_data)
    assert result["revision"] == snap["rev"] + 1
    assert remote.tool("batch", dry_run=False, **request_data)["replayed"]
    saved = post(owner, "sync")["doc"]
    home = saved["pages"][pid]["blocks"]
    first = next(i for i, b in enumerate(home) if b["id"] == toggle["id"]) + 1
    assert home[first]["type"] == "page" and home[first]["depth"] == 1
    assert home[first + 1]["html"] == "子项"
    desk = saved["pages"][home[first]["page"]]
    assert desk["showcase"] and desk["full"] and desk["parent"] == pid
    table = desk["blocks"][0]
    assert table["db"] == did and table["linked"]
    data = saved["dbs"][did]
    col = data["columns"][-1]
    assert [v["color"] for v in col["options"]] == ["pink", "yellow"]
    assert len(data["order"]) == 1
    row = remote.tool("get_page", page_id=data["order"][0])
    assert row["primary_properties"] == [col["id"]] and row["showcase"]
    base, gallery = table["views"]
    assert base["columnOrder"] == ["title", col["id"], data["columns"][1]["id"]]
    assert base["widths"][col["id"]] == 200 and base["layout"] == "table"
    assert gallery["layout"] == "gallery" and gallery["showTabs"] and gallery["showToolbar"]
    assert len(next(b for b in home if b.get("db") == did)["views"]) == 1
    for item in [
        operation("create_page", parent_id=pid, title="bad", under_toggle_id=ids[0]),
        operation("add_property", database_id=did, column=dict(name="空", type="text", option_colors=["green"])),
        operation("create_view", page_id=pid, database_id=did, block_id=source["block_id"], name="外部", layout="table"),
        operation("create_view", database_id=did, name="重复", layout="table", column_order=["类别", col["id"]]),
        operation("format_page", page_id=pid, primary_properties=["类别"]),
        operation("format_page", page_id=row["id"], primary_properties=["title"]),
    ]:
        assert remote.tool("batch", operations=[item], if_revision=result["revision"], failed=True)["status"] == 422
    assert post(owner, "sync")["doc"] == saved
    remote.tool("format_page", page_id=row["id"], primary_properties=[], if_revision=result["revision"])
    assert "primary_properties" not in remote.tool("get_page", page_id=row["id"])


def test_menu_preserves_private_property_layout(server):
    from conftest import add
    from test_policies import group_db

    app, owner, _ = server
    member = add(app, owner, "tea")
    user = post(member, "sync")["user"]["id"]
    pid, did, row, _ = group_db(owner, user)
    state = post(owner, "sync")
    page = state["doc"]["pages"][row]
    page["primaryProperties"] = ["body", "confidential"]
    commit(owner, state, {row: page})
    post(owner, "grant", page=pid, target=user, role=1)
    post(owner, "rules", page=pid, db=did, rules=dict(
        person="assignee", onlyAssigned=True, assigned=3, columns={"confidential": {"default": 0}}))
    current = post(member, "sync")
    visible = current["doc"]["pages"][row]
    assert "primaryProperties" not in visible and "confidential" not in str(visible)
    visible["props"]["body"] = "更改备注"
    commit(member, current, {row: visible})
    after = post(owner, "sync")["doc"]["pages"][row]
    assert after["primaryProperties"] == ["body", "confidential"]
    assert after["props"]["body"] == "更改备注"


def test_menu_native_agent_links_child_database_with_multiple_views(models):
    app, owner, _, _ = models
    _, pid, _, _, _, db = setup_menu(app, owner)
    before = post(owner, "sync")["doc"]
    result = request(
        owner, "generate", mode="agent", model="quill", wholePage=pid, pages=[pid],
        dbs=[db["database_id"]], prompt="模板数据库多视图演示，在折叠区创建子页，关联菜单并添加表格和画廊。",
    )[-1]["finished"]
    plan = result["plan"]
    assert [x["tool"] for x in plan["operations"]] == [
        "create_page", "format_page", "link_database", "create_view",
    ]
    assert not plan.get("automatic") and post(owner, "sync")["doc"] == before
    request(owner, "approve", id=plan["id"])
    saved = post(owner, "sync")["doc"]
    child = next(p for p in saved["pages"].values() if p["title"] == "模板数据库")
    assert child["parent"] == pid and child["showcase"] and child["full"]
    table = child["blocks"][0]
    assert table["linked"] and table["db"] == db["database_id"]
    assert [v["layout"] for v in table["views"]] == ["table", "gallery"]
    assert table["views"][0]["widths"] == {"title": 280}
    assert saved["dbs"] == before["dbs"]
    request(owner, "undo", id=plan["id"])
    undone = post(owner, "sync")["doc"]
    assert undone["pages"][pid]["blocks"] == before["pages"][pid]["blocks"]
