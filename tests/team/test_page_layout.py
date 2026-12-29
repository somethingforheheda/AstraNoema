"""Same dashboard, via real MCP HTTP and a scripted in-app assistant. No network resources required."""

import copy

from conftest import commit, post, request
from test_agent_graph import Script, call
from test_mcp_writes import RIGHTS, new_note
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
