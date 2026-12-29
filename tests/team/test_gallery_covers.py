"""Real MCP and sidebar entry points for gallery cover framing."""

import copy

import pytest

from conftest import post, request
from test_mcp_writes import RIGHTS, new_note
from test_remote_mcp import Remote

# One tiny PNG. The assistant only sees the block id and safe label.
PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="


def setup_image(app, owner):
    pid, other, ids = new_note(owner)
    remote = Remote(app, owner, dict(pages=[pid], children=True, rights=RIGHTS))
    asset = remote.tool("upload_attachment", page_id=pid, mime="image/png", base64=PIXEL)
    attached = remote.tool("attach_asset", page_id=pid, asset_id=asset["asset_id"],
                           filename="reading.png", if_revision=post(owner, "sync")["rev"])
    return remote, pid, other, ids, attached["block_id"], asset["asset_id"]


def test_cover_mode_roundtrip_and_invalid_combinations(server):
    app, owner, _ = server
    remote, pid, other, _, image, _ = setup_image(app, owner)
    state = post(owner, "sync")
    original = state["doc"]["pages"][pid]
    assert remote.tool("format_page", page_id=pid, cover_mode="fit", failed=True,
                       if_revision=state["rev"])["status"] == 422

    def read():
        return remote.tool("get_page", page_id=pid, format="blocks")

    def change(**kw):
        rev = read()["revision"]
        remote.tool("format_page", page_id=pid, if_revision=rev, **kw)
        return read()

    data = change(cover_block_id=image, cover_mode="fit", card_focus_y=28)
    assert data["has_cover"] and data["cover_mode"] == "fit" and data["card_focus_y"] == 28
    assert change(cover_mode="fill", cover_position=76)["cover_position"] == 76
    assert read()["cover_mode"] == "fill"
    assert "cover_mode" not in change(cover_mode="auto")
    assert read()["card_focus_y"] == 28
    change(cover_mode="fit")
    assert "cover_mode" not in change(cover_preset=0)
    for args in (dict(cover_mode="fit"), dict(cover_mode="missing"), dict(clear_cover=True, cover_mode="fill")):
        assert remote.tool("format_page", page_id=pid, failed=True, if_revision=read()["revision"], **args)["status"] == 422
    change(cover_block_id=image, cover_mode="fit")
    assert "cover_mode" not in change(clear_cover=True)
    assert not read()["has_cover"]
    after = post(owner, "sync")["doc"]["pages"][pid]
    assert after["blocks"] == original["blocks"] and after["props"] == original["props"]
    assert remote.tool("format_page", failed=True, page_id=other, cover_mode="fit",
                       if_revision=read()["revision"])["status"] in (403, 404)


def test_sidebar_new_record_uses_selected_saved_image_and_undo(models):
    app, owner, _, _ = models
    _, pid, _, _, image, asset = setup_image(app, owner)
    before = post(owner, "sync")["doc"]
    result = request(
        owner, "generate", mode="agent", model="quill", wholePage=pid, pages=[pid],
        prompt="完整书封画廊演示，在当前页创建阅读清单，用这张图片给新书做封面，添加关联画廊并完整显示。",
    )[-1]["finished"]
    plan = result["plan"]
    assert [o["tool"] for o in plan["operations"]] == [
        "create_database", "create_record", "format_page", "link_database", "format_page",
    ]
    assert not plan.get("automatic") and post(owner, "sync")["doc"] == before
    assert image in str(plan["operations"]) and asset not in str(plan["operations"])
    request(owner, "approve", id=plan["id"])
    saved = post(owner, "sync")["doc"]
    root = saved["pages"][pid]
    child = next(p for p in saved["pages"].values() if p["title"] == "午后读本")
    assert child["parent"] == pid and child["cover"]["asset"] == asset and child["coverMode"] == "fit"
    assert child["showcase"] and len(child["primaryProperties"]) == 1
    assert root["blocks"][:len(before["pages"][pid]["blocks"])] == before["pages"][pid]["blocks"]
    link = root["blocks"][-1]
    assert link["linked"] and link["db"] == child["db"]
    v = link["views"][0]
    assert v["showToolbar"] and v["showTabs"] and v["fit"] and v["cardRatio"] == "16:9"
    assert v["filters"] and v["layout"] == "gallery" and v["preview"] == "cover"
    request(owner, "undo", id=plan["id"])
    restored = post(owner, "sync")["doc"]
    assert restored["pages"][pid]["blocks"] == before["pages"][pid]["blocks"]
    assert restored["pages"][child["id"]]["trash"]
    assert restored["dbs"][child["db"]]["trash"]


def test_cover_source_is_limited_to_whole_page_and_new_descendants(models):
    from team.access import Scope, account
    from team.agents import Proposal
    from team.core import Problem

    app, owner, site, _ = models
    _, pid, other, ids, image, asset = setup_image(app, owner)
    state = post(owner, "sync")
    with site.db() as db:
        scope = Scope(db, account(db, state["user"]["id"]))
        plan = Proposal(scope, [pid, other], [], whole=pid)
        assert asset not in plan.read_slice(pid, 0)
        child = plan.prepare("create_page", dict(title="读书", parent_id=pid))["id"]
        sibling = plan.prepare("create_page", dict(title="其他", parent_id=other))["id"]
        settings = dict(page_id=child, cover_block_id=image, cover_mode="fit")
        before = copy.deepcopy(plan.doc)
        for patch in (dict(page_id=sibling), dict(page_id=other),
                      dict(cover_block_id=ids[0]), dict(cover_block_id="missing")):
            with pytest.raises(Problem):
                plan.prepare("format_page", {**settings, **patch})
            assert plan.doc == before
        plan.prepare("format_page", settings)
        assert plan.doc["pages"][child]["cover"]["asset"] == asset
        assert plan.doc["pages"][pid]["blocks"] == before["pages"][pid]["blocks"]
        for options in [dict(block_ids=[image]), dict(layout_only=True), dict(can_write=False)]:
            narrow = Proposal(scope, [pid], [], whole=pid, **options)
            with pytest.raises(Problem):
                narrow.prepare("format_page", dict(page_id=pid, cover_block_id=image, cover_mode="fit")
                               if not options.get("layout_only") else settings)
