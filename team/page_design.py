"""A single-page, permission-filtered projection and scoped mutations for AI previews."""

from __future__ import annotations

import notebook_api as api

from .core import Problem, need

B, IDS, COLORS = api.B, api.IDS, api.FORMAT_COLORS
obj = api.closed_object
FORMAT = obj(api.FORMAT_FIELDS, ["page_id"])


def link_labels(s, p):
    """Only resolve visible labels. Never put a linked document in the tool scope."""
    labels, titles = {}, {}
    for block in p["blocks"]:
        kind = block["type"]
        if kind not in ("page", "link", "database"):
            continue
        database = kind == "database"
        key = block["db" if database else "page"]
        target = s.dbs.get(key) if database else None
        pid = target["page"] if target else key
        index = (database, key)
        if index not in titles:
            allowed = (not database or bool(target and s.db_role(key))) and s.ai_ok(pid)
            if allowed:
                sql = (
                    "SELECT json_extract(data, '$.title') FROM dbs WHERE id=?"
                    if database
                    else "SELECT json_extract(data, '$.title') FROM pages WHERE id=?"
                )
                # Page/link titles displayed on this page are labels, not authority
                # to read the referenced page, its attachments, or the table rows.
                value = s.db.execute(sql, (key,)).fetchone()
                titles[index] = (value[0] or "无标题") if value else None
            else:
                titles[index] = None
        item = {"label": titles[index] or "受限内容"}
        if database and titles[index]:
            item["views"] = [
                {k: v[k] for k in ("id", "name", "layout", "cardSize", "cardRatio", "fit", "presentation") if k in v}
                for v in block["views"]
            ]
        labels[block["id"]] = item
    return labels


def page_content(doc, pid, labels):
    page = doc["pages"][pid]
    blocks = []
    groups = {}
    for b in page["blocks"]:
        kind = b["type"]
        node = {"block_id": b["id"], "type": kind}
        if kind in ("page", "link", "database"):
            node.update(labels.get(b["id"], {"label": "页面链接" if kind != "database" else "数据库"}))
            if kind == "database" and b["db"] in doc["dbs"]:
                node.update(database_id=b["db"], linked=bool(b.get("linked")))
        elif b.get("media") or kind in ("image", "video", "audio", "file", "pdf", "embed", "bookmark"):
            # No binary content, internal download handles or presigned media URLs.
            node["text"] = b.get("caption") or b.get("name") or (b.get("media") or {}).get("name", "")
        else:
            node["text"] = api.block_md(doc, b)
        if b.get("columns") and isinstance(b["columns"], str):
            node["column_group"] = groups.setdefault(b["columns"], len(groups) + 1)
            side = b.get("side", 0)
            node["side"] = ("left", "right")[side] if side in (0, 1) else str(side + 1)
            node["lane"] = side
            if b.get("columnWidths"):
                node["widths"] = b["columnWidths"]
            if b.get("columnPath"):
                node["column_path"] = b["columnPath"]
        if kind == "widget":
            node.update(kind=b.get("kind"), tone=b.get("tone"), caption=b.get("caption", ""))
        if kind in ("image", "video"):
            node.update(width=b.get("width", 100), align=b.get("align", "center"), has_link=bool(b.get("href")))
            if kind == "image":
                media = b.get("media") or {}
                node["saved_image"] = bool(media.get("asset") and not media.get("url") and not b.get("upload"))
        if b.get("depth"):
            node["depth"] = b["depth"]
        if b.get("color") in COLORS:
            node.update(color=b["color"], background=bool(b.get("bg")))
        blocks.append(node)
    result = dict(
        page_id=pid,
        title=page["title"],
        icon=page.get("icon", "")[:24],
        blocks=blocks,
        full=bool(page.get("full")),
        small=bool(page.get("small")),
        showcase=bool(page.get("showcase")),
        primary_properties=page.get("primaryProperties", []) if page.get("db") in doc["dbs"] else [],
        font=page.get("font", "default"),
        has_cover=bool(page.get("cover")), cover_position=page.get("position", 50),
        cover_mode=page.get("coverMode", "auto"),
        locked=bool(page.get("locked")),
    )
    if page.get("db") in doc["dbs"]:
        result["properties"] = api.record_props(doc["dbs"][page["db"]], page)
    return result


BLOCK_EDITS = ("before", "after", "replace", "delete", "move_before", "move_after")
SPLICE = obj(
    {
        **api.PAGE,
        "action": {**api.S, "enum": BLOCK_EDITS},
        "block_ids": IDS,
        "anchor_id": api.IDENT,
        "markdown": {**api.S, "maxLength": 120000},
    },
    ["page_id", "action", "block_ids"],
)
BLOCK_ATTRS = {
    "caption": {"image", "video", "audio", "file", "pdf", "embed", "bookmark"},
    "alt": {"image"},
    "language": {"code"},
    "closed": {"toggle"},
    "emoji": {"callout"},
}


def update_block(doc, args, selected):
    fields = {
        key: B if key == "closed" else {**api.S, "maxLength": 4000 if key in ("caption", "alt") else 40}
        for key in BLOCK_ATTRS
    }
    api.check_schema(args, obj({**api.BLOCK, **fields}, ["page_id", "block_id"]))
    page = api.get_page(doc, args["page_id"], write=True)
    bid = args["block_id"]
    need(not selected or bid in selected, "只能编辑所选区块")
    _, block = api.find_block(page, bid)
    keys = args.keys() & BLOCK_ATTRS.keys()
    need(keys and all(block["type"] in BLOCK_ATTRS[k] for k in keys), "该区块不支持这些属性", 422)
    block.update({k: args[k] for k in keys})
    page["updated"] = api.timestamp()
    return {"block_id": bid}


def _complete_column_groups(items, start, end):
    """An explicit delete can span lanes only at the boundary of whole groups."""

    def path(block):
        outer = block.get("columns")
        if not outer:
            return ()
        nested = block.get("columnPath", [])
        need(isinstance(nested, list) and len(nested) < 3, "请逐栏选择区块", 422)
        result = []
        for slot in [{"id": outer, "side": block.get("side", 0)}, *nested]:
            need(
                isinstance(slot, dict) and isinstance(slot.get("id"), str) and slot["id"]
                and type(slot.get("side")) is int and 0 <= slot["side"] < 6,
                "请逐栏选择区块", 422,
            )
            result.append((slot["id"], slot["side"]))
        return tuple(result)

    lanes = [path(b) for b in items[start:end]]
    # Sibling groups inside one shared outer lane can be removed independently.
    level = 0
    for slots in zip(*lanes):
        if len(set(slots)) != 1:
            break
        level += 1

    def group(lane):
        if len(lane) > level:
            return lane[:level], lane[level][0]

    groups = {group(lane) for lane in lanes} - {None}
    outer = {lane[0][0] for lane in lanes if lane}
    return bool(groups) and all(
        group(path(b)) not in groups
        for i, b in enumerate(items)
        if (i < start or i >= end) and isinstance(b.get("columns"), str) and b["columns"] in outer
    )


def edit_blocks(doc, args, selected):
    """Splice a bounded run in place. Never take a model-supplied block object or source URL."""
    api.check_schema(args, SPLICE)
    page = api.get_page(doc, args["page_id"], write=True)
    need(not page.get("database"), "数据库页面请使用记录和视图工具")
    items = page["blocks"]
    positions = {b["id"]: i for i, b in enumerate(items)}
    ids, action = args["block_ids"], args["action"]
    moving = action.startswith("move_")
    writing = action in ("before", "after", "replace")
    need(("markdown" in args) == writing and ("anchor_id" in args) == moving, "请核对区块操作参数", 422)
    anchor = args.get("anchor_id")
    targets = set(ids) | ({anchor} if moving else set())
    need(targets <= positions.keys() and (not selected or targets <= selected), "操作超出区块范围")
    start = positions[ids[0]]
    end = start + len(ids)
    old = items[start:end]
    need([b["id"] for b in old] == ids, "请按顺序选择连续区块", 422)
    first = old[0]
    depth = first.get("depth", 0)
    one_lane = all(api.same_block_lane(first, b) for b in old[1:])
    if writing:
        need(one_lane, "插入或替换请逐栏指定区块", 422)
    if action == "delete" and not one_lane:
        need(_complete_column_groups(items, start, end), "跨栏删除请明确列出完整分栏组的全部区块", 422)
    elif action == "delete":
        end = api.block_subtree_end(items, start, end)
        old = items[start:end]
        need(not selected or all(b["id"] in selected for b in old), "请一并选中下级区块")
    if action == "after" and len(ids) == 1 and not selected:
        end = api.block_subtree_end(items, start)
    if action != "before":
        need(end == len(items) or items[end].get("depth", 0) <= depth
             or not api.same_block_lane(old[-1], items[end]), "请保留完整的缩进组", 422)
    if action in ("delete", "replace") or moving:
        need(all(b.get("depth", 0) >= depth for b in old), "不能跨越缩进组", 422)
    if action in ("delete", "replace"):
        need(
            not any(b["type"] == "page" or (b["type"] == "database" and not b.get("linked")) for b in old),
            "请单独处理子页面或源数据库",
            422,
        )
    if moving:
        need(anchor not in ids, "移动目标不能在选区内", 422)
        dest = positions[anchor]
        if selected:
            need(
                all(b["id"] in selected for b in items[min(start, dest) : max(end, dest + 1)]),
                "不能跨越未选中的区块",
            )
        dest += int(action == "move_after")
        candidate = items.copy()
        del candidate[start:end]
        if dest >= end:
            dest -= len(old)
        candidate[dest:dest] = old
        api.reorder_blocks(page, [b["id"] for b in candidate])
        replacement = old
    else:
        replacement = []
        if writing:
            need(args["markdown"].strip(), "需要非空 Markdown", 422)
            replacement = api.markdown_blocks(args["markdown"].strip())
            for b in replacement:
                b["depth"] = b.get("depth", 0) + depth
                need(b["depth"] <= 8, "嵌套过深", 422)
                api.inherit_block_slot(b, first)
        if action == "before":
            end = start
        elif action == "after":
            start = end
        elif action == "replace":
            replacement[0]["id"] = first["id"]
        items[start:end] = replacement
        if not items:
            items.append(api.make_block())
    page["updated"] = api.timestamp()
    return {"block_ids": [b["id"] for b in replacement], "affected": [b["id"] for b in old]}


def rewrite_page(doc, args, kind, original):
    """Replace the body only. Versions and the undo receipt already hold the previous page."""
    api.check_schema(
        args, obj({**api.PAGE, "markdown": {**api.S, "maxLength": 120000}}, ["page_id", "markdown"])
    )
    page = api.get_page(doc, args["page_id"], write=True)
    need(
        not page.get("database") and (kind == "database" or args["markdown"].strip()),
        "需要普通页面和非空正文",
        422,
    )
    body = api.markdown_blocks(args["markdown"].strip())
    if kind == "checklist":
        need(
            any(b["type"] == "todo" and api.text_of(b["html"]).strip() for b in body),
            "需要可勾选的清单项",
            422,
        )
    # Keep newly created inline sources and children visible, regardless of tool order.
    old_ids = {b["id"] for b in original}
    body.extend(b for b in page["blocks"] if b["type"] in ("page", "database") and b["id"] not in old_ids)
    page["blocks"] = body
    page["updated"] = api.timestamp()
    return {"page_id": page["id"], "added": len(body), "replaced": len(original)}



def format_page(doc, args, *, image_source=None):
    api.check_schema(args, FORMAT)
    try:
        return api.format_page(doc, args, image_source=image_source)
    except api.APIError as exc:
        raise Problem(str(exc), exc.status) from exc


def selected_doc(doc, pid, ids, *, allow_removed=False):
    """The tools and plain chat see the exact same bounded projection."""
    if not ids:
        return doc
    page = doc["pages"][pid]
    narrowed = [b for b in page["blocks"] if b["id"] in ids]
    need(allow_removed or len(narrowed) == len(ids), "选择已改变，请重新框选区块", 409)
    selected = {**page, "blocks": narrowed, "props": {}}
    return {**doc, "pages": {**doc["pages"], pid: selected}}


def change_selection(doc, pid, ids, operation, args):
    # A partial request is never allowed to change the page, database,
    # unselected siblings or a reference page. Even all=true replaces only
    # inside the projected subset. Keep every other slot and block unchanged.
    need(
        args.get("page_id") == pid
        and operation in ("edit_block", "replace_text", "format_page", "reorder_blocks", "update_table"),
        "只能修改选中的区块",
    )
    original = doc["pages"][pid]
    positions = [i for i, b in enumerate(original["blocks"]) if b["id"] in ids]
    view = selected_doc(doc, pid, ids, allow_removed=True)
    ids = {b["id"] for b in view["pages"][pid]["blocks"]}
    need(ids, "选区已为空")
    if operation == "format_page":
        need(set(args) <= {"page_id", "blocks", "columns"}, "不能调整整页样式")
    if operation == "reorder_blocks" or "columns" in args:
        need(positions[-1] - positions[0] + 1 == len(ids), "请先连续选择区块")
        end = positions[-1] + 1
        items = original["blocks"]
        need(
            not items[positions[0]].get("depth") and (end == len(items) or not items[end].get("depth")),
            "不能拆开缩进组",
        )
        groups = {b["columns"] for b in items if b["id"] in ids and b.get("columns")}
        need(not any(b["id"] not in ids and b.get("columns") in groups for b in items), "不能拆开分栏")
    result = (
        format_page(view, args) if operation == "format_page" else api.write_note(view, operation, args, None)
    )
    modified = view["pages"][pid]
    need(len(modified["blocks"]) == len(ids) and {b["id"] for b in modified["blocks"]} == ids)
    for i, b in zip(positions, modified["blocks"]):
        original["blocks"][i] = b
    original["updated"] = modified["updated"]
    return result
