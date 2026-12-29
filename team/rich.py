"""Use Yrs shared text for concurrent changes to a field, including inline marks.

The server derives changes from a persisted base version. Clients never upload
untrusted binary updates and remote clients cannot access tombstoned text.
"""

import re
from difflib import SequenceMatcher
from html import escape
from html.parser import HTMLParser

from pycrdt import Doc, Text

from .core import Problem, need


class Runs(HTMLParser):
    tags = {
        "b",
        "i",
        "strong",
        "em",
        "s",
        "del",
        "strike",
        "u",
        "code",
        "mark",
        "a",
        "span",
        "sub",
        "sup",
        "kbd",
    }

    def __init__(self, source):
        super().__init__()
        self.content = []
        self.attrs = []
        self.stacks = {}
        self.feed(source)
        self.close()

    def handle_starttag(self, tag, attrs):
        if tag == "br":
            self.handle_data("\n")
        if tag not in self.tags:
            return
        data = ""
        for k, v in attrs:
            if not v:
                continue
            if (
                k
                in ("data-ref", "data-person", "data-bl-private", "data-bl-equation", "data-mark", "class")
                and re.fullmatch("[a-zA-Z0-9_ -]+", v)
                or (tag == "a" and k == "href" and re.match(r"^(?:https?://|#/)", v))
                or (k == "style" and re.fullmatch(r"[-a-zA-Z0-9#%(), .:;]+", v) and "url" not in v.lower())
            ):
                data += " " + k + '="' + escape(v, quote=True) + '"'
                if tag == "span" and k == "data-bl-equation" and v == "1":
                    data += ' contenteditable="false"'
        self.stacks.setdefault(tag, []).append(data or " ")

    def handle_endtag(self, tag):
        layers = self.stacks.get(tag)
        if layers:
            layers.pop()
            if not layers:
                del self.stacks[tag]

    def handle_data(self, data):
        snap = {k: "\x1f".join(v) for k, v in self.stacks.items()}
        self.content.extend(data)
        self.attrs.extend([snap] * len(data))

    def runs(self, start, end):
        while start < end:
            old = self.attrs[start]
            i = start + 1
            while i < end and self.attrs[i] == old:
                i += 1
            yield "".join(self.content[start:i]), old
            start = i


def _emit_run(out, part, attrs):
    names = sorted((attrs or {}).keys())
    for tag in names:
        for attr in attrs[tag].split("\x1f"):
            out.append("<" + tag + attr.rstrip() + ">")
    out.append(escape(part, quote=False).replace("\n", "<br>"))
    for tag in reversed(names):
        for _ in attrs[tag].split("\x1f"):
            out.append("</" + tag + ">")


def render(content):
    out = []
    for part, attrs in content.diff():
        _emit_run(out, part, attrs)
    return "".join(out)


def fork(snapshot, base, target, client):
    doc = Doc({"text": Text()}, client_id=client)
    doc.apply_update(snapshot)
    content = doc["text"]
    offsets = [0]
    for c in base.content:
        offsets.append(offsets[-1] + len(c.encode()))
    operations = SequenceMatcher(
        None, base.content, target.content, autojunk=len(base.content) > 2000
    ).get_opcodes()
    with doc.transaction():
        for tag, a, b, x, y in reversed(operations):
            if tag == "equal":
                i = a
                while i < b:
                    before = base.attrs[i]
                    after = target.attrs[i - a + x]
                    end = i + 1
                    while end < b and before == base.attrs[end] and after == target.attrs[end - a + x]:
                        end += 1
                    if before != after:
                        content.format(
                            offsets[i],
                            offsets[end],
                            {
                                k: after.get(k)
                                for k in before.keys() | after.keys()
                                if before.get(k) != after.get(k)
                            },
                        )
                    i = end
            else:
                if b > a:
                    del content[offsets[a] : offsets[b]]
                point = offsets[a]
                for chars, attrs in target.runs(x, y):
                    content.insert(point, chars, attrs)
                    point += len(chars.encode())
    return doc


def concurrent(base, local, remote, plain=False):
    need(
        all(isinstance(s, str) and len(s) < 64000 for s in [base, local, remote]),
        "文本过长，请对照版本处理",
        409,
    )
    if plain:
        base, local, remote = map(escape, (base, local, remote))
    before, left, right = map(Runs, (base, local, remote))

    # Applying two overlapping replacements blindly would concatenate incompatible
    # edits. Stop for a choice when both writers replace the same original text.
    def spans(target):
        return [
            (start, end, target.content[i:j])
            for tag, start, end, i, j in SequenceMatcher(
                None, before.content, target.content, autojunk=len(before.content) > 2000
            ).get_opcodes()
            if tag in ("replace", "delete")
        ]

    a_spans = spans(left)
    b_spans = spans(right)
    i = j = 0
    while i < len(a_spans) and j < len(b_spans):
        a, b = a_spans[i], b_spans[j]
        if a[0] < b[1] and b[0] < a[1] and (a[2] or b[2]):
            need(False, "同一段文字有两份修改，请对照后再保存", 409)
        if a[1] <= b[1]:
            i += 1
        else:
            j += 1
    original = fork(Doc({"text": Text()}, client_id=1).get_update(), Runs(""), before, 2)
    snapshot = original.get_update()
    a = fork(snapshot, before, left, 4)
    b = fork(snapshot, before, right, 3)
    a.apply_update(b.get_update())
    return a["text"].to_py() if plain else render(a["text"])


MISSING = object()


def _same_boolean_types(left, right):
    """Python equality already established matching keys, lengths and values."""
    if left is right or type(left) is str:
        return True
    if isinstance(left, dict):
        for key, value in left.items():
            if not _same_boolean_types(value, right[key]):
                return False
    elif isinstance(left, list):
        for a, b in zip(left, right):
            if not _same_boolean_types(a, b):
                return False
    else:
        return (type(left) is bool) == (type(right) is bool)
    return True


def same_json(left, right):
    # Reject ordinary changes in native code. Only equal subtrees need a check
    # for 0 == False or 1 == True. Integers and floats remain JSON numbers.
    return left is right or (left == right and _same_boolean_types(left, right))


def _with_path(path, fn, *args):
    try:
        return fn(*args)
    except Problem as exc:
        if exc.status == 409 and "path" not in exc.details:
            exc.details["path"] = ".".join(path)
        raise


def _date_value(value):
    return (isinstance(value.get("start"), str) and isinstance(value.get("end", ""), str)
            and value.keys() <= {"start", "end"})


def _table_cells(blocks, path):
    """Only unambiguous positions in an unchanged rectangular grid can merge."""
    def conflict(suffix=()):
        raise Problem("这里也被其他人改过，请对照后再保存", 409, path=".".join((*path, *suffix)))

    grids = [b.get("cells") for b in blocks]
    if (not all(isinstance(grid, list) and grid for grid in grids)
            or not all(same_json(b.get("merges", []), blocks[0].get("merges", [])) for b in blocks)
            or not isinstance(grids[0][0], list) or not grids[0][0]):
        conflict()
    height, width = len(grids[0]), len(grids[0][0])
    for grid in grids:
        if len(grid) != height or any(not isinstance(row, list) or len(row) != width
                                      or not all(isinstance(cell, str) for cell in row) for row in grid):
            conflict()
    result = []
    for y, rows in enumerate(zip(*grids)):
        merged = []
        for x, (base, local, remote) in enumerate(zip(*rows)):
            if local != remote and local != base and remote != base:
                conflict((str(y), str(x)))
            merged.append(remote if local == base else local)
        result.append(merged)
    return result


def _collapse_lanes(before, blocks):
    """A peer can add a block to a column whose other side was just removed."""
    def sides(items):
        groups = {}
        for b in items:
            if not isinstance(b.get("columns"), str):
                continue
            path = b.get("columnPath", [])
            slots = [(b["columns"], b.get("side", 0))]
            if isinstance(path, list):
                slots.extend((p.get("id"), p.get("side", 0)) for p in path if isinstance(p, dict))
            for key, side in slots:
                if isinstance(key, str) and key and type(side) is int and 0 <= side < 6:
                    groups.setdefault(key, set()).add(side)
        return groups

    original = sides(before)
    if not original:
        return blocks
    collapsed = {key for key, lanes in sides(blocks).items() if len(lanes) == 1 and len(original.get(key, ())) > 1}
    if not collapsed:
        return blocks
    for i, b in enumerate(blocks):
        if not isinstance(b.get("columns"), str):
            continue
        path = b.get("columnPath", [])
        if not isinstance(path, list) or not all(isinstance(p, dict) and isinstance(p.get("id"), str) for p in path):
            continue
        kept = [p for p in path if p["id"] not in collapsed]
        if b["columns"] not in collapsed and len(kept) == len(path):
            continue
        current = dict(b)
        current.pop("columnPath", None)
        if b["columns"] in collapsed:
            for key in ("columns", "side", "columnWidths", "columnCount", "columnRatio"):
                current.pop(key, None)
            if kept:
                slot = kept.pop(0)
                current.update(columns=slot["id"], side=slot.get("side", 0))
                if "widths" in slot:
                    current["columnWidths"] = slot["widths"]
        if kept:
            current["columnPath"] = kept
        blocks[i] = current
    return blocks


def merge(base, mine, theirs, path=()):
    if same_json(mine, theirs) or same_json(base, theirs):
        return mine
    if same_json(mine, base):
        return theirs
    key = path[-1] if path else ""
    if key in ("updated", "seq") and type(base) is not bool and type(mine) is int and type(theirs) is int:
        return max(mine, theirs)
    if key in ("html", "title") and all(isinstance(x, str) for x in [base, mine, theirs]):
        return _with_path(path, concurrent, base, mine, theirs, key == "title")
    if all(isinstance(x, dict) for x in [base, mine, theirs]):
        # The two endpoints form one property. Both writers changed it:
        # merging keys here could create a range neither user selected.
        if len(path) >= 2 and path[-2] == "props" and all(map(_date_value, (base, mine, theirs))):
            raise Problem("这里也被其他人改过，请对照后再保存", 409, path=".".join(path))
        result = {}
        blocks = (base, mine, theirs)
        table = len(path) == 3 and path[:2] == ("blocks", "items") and all(b.get("type") == "table" for b in blocks)
        for k in dict.fromkeys([*theirs, *mine, *base]):
            if (table and k == "cells" and not same_json(base.get(k), mine.get(k))
                    and not same_json(base.get(k), theirs.get(k)) and not same_json(mine.get(k), theirs.get(k))):
                result[k] = _table_cells(blocks, (*path, k))
                continue
            v = merge(base.get(k, MISSING), mine.get(k, MISSING), theirs.get(k, MISSING), (*path, k))
            if v is not MISSING:
                result[k] = v
        return result
    if all(isinstance(x, list) for x in [base, mine, theirs]):
        if all(
            isinstance(z, dict) and isinstance(z.get("id"), str)
            for a in (base, mine, theirs)
            for z in a
        ):
            maps = [{v["id"]: v for v in arr} for arr in (base, mine, theirs)]
            if any(len(m) != len(arr) for m, arr in zip(maps, (base, mine, theirs))):
                raise Problem("这里也被其他人改过，请对照后再保存", 409, path=".".join(path))
            obj = merge(*maps, (*path, "items"))
            order = _with_path(
                path,
                order_merge,
                *[[v["id"] for v in arr if v["id"] in obj] for arr in (base, mine, theirs)],
            )
            need(
                len(order) == len(obj) and set(order) == obj.keys(),
                "内容顺序同时被修改",
                409,
                path=".".join(path),
            )
            ordered = [obj[i] for i in order]
            return _collapse_lanes(base, ordered) if path == ("blocks",) else ordered
        if key in ("order", "templates", "favorites", "columnOrder", "hidden") and all(
            isinstance(z, str) for a in (base, mine, theirs) for z in a
        ):
            base_ids = set(base)
            keep = base_ids & set(mine) & set(theirs)
            return _with_path(
                path,
                order_merge,
                *[[i for i in a if i not in base_ids or i in keep] for a in (base, mine, theirs)],
            )
    raise Problem("这里也被其他人改过，请对照后再保存", 409, path=".".join(path))


def _extract_anchored_runs(seq, surviving_base, include_ids):
    runs = []
    last_surviving = None
    current_run = []
    run_left = None
    for item_id in seq:
        if item_id in surviving_base:
            if current_run:
                runs.append((run_left, item_id, current_run))
                current_run = []
            last_surviving = item_id
        elif item_id in include_ids:
            if not current_run:
                run_left = last_surviving
            current_run.append(item_id)
    if current_run:
        runs.append((run_left, None, current_run))
    return runs


def _resolve_unambiguous_slot(left, right, skel_pos, skel_len):
    if left is None:
        left_slot = 0
    else:
        if left not in skel_pos:
            return None
        left_slot = skel_pos[left] + 1
    if right is None:
        right_slot = skel_len
    else:
        if right not in skel_pos:
            return None
        right_slot = skel_pos[right]
    return left_slot if left_slot == right_slot else None


def _merge_slot_sequences(theirs_seq, mine_seq):
    if not mine_seq:
        return list(theirs_seq)
    if not theirs_seq:
        return list(mine_seq)
    mine_set = set(mine_seq)
    theirs_set = set(theirs_seq)
    theirs_common = [i for i in theirs_seq if i in mine_set]
    mine_common = [i for i in mine_seq if i in theirs_set]
    if theirs_common != mine_common:
        return None
    out = []
    ti = mi = 0
    for anchor in theirs_common:
        while ti < len(theirs_seq) and theirs_seq[ti] != anchor:
            out.append(theirs_seq[ti])
            ti += 1
        while mi < len(mine_seq) and mine_seq[mi] != anchor:
            out.append(mine_seq[mi])
            mi += 1
        out.append(anchor)
        ti += 1
        mi += 1
    out.extend(theirs_seq[ti:])
    out.extend(mine_seq[mi:])
    return out


def order_merge(base, mine, theirs):
    if theirs == base:
        return list(mine)
    if mine == base:
        return list(theirs)

    base_set = set(base)
    mine_set = set(mine)
    theirs_set = set(theirs)
    surviving_base = base_set & mine_set & theirs_set

    base_seq = [i for i in base if i in surviving_base]
    theirs_seq = [i for i in theirs if i in surviving_base]
    mine_seq = [i for i in mine if i in surviving_base]

    theirs_reordered = theirs_seq != base_seq
    mine_reordered = mine_seq != base_seq
    need(
        not (theirs_reordered and mine_reordered and theirs_seq != mine_seq),
        "内容顺序同时被修改",
        409,
    )

    skeleton = mine_seq if mine_reordered else theirs_seq
    skel_pos = {item_id: idx for idx, item_id in enumerate(skeleton)}

    theirs_added = theirs_set - base_set
    mine_added = mine_set - base_set
    both_added = theirs_added & mine_added

    theirs_runs = _extract_anchored_runs(theirs, surviving_base, theirs_added)
    mine_runs = _extract_anchored_runs(mine, surviving_base, mine_added)

    theirs_slots = [[] for _ in range(len(skeleton) + 1)]
    mine_slots = [[] for _ in range(len(skeleton) + 1)]
    theirs_shared_slot = {}

    for left, right, run in theirs_runs:
        slot = _resolve_unambiguous_slot(left, right, skel_pos, len(skeleton))
        need(slot is not None, "内容顺序同时被修改", 409)
        for item_id in run:
            if item_id in both_added:
                theirs_shared_slot[item_id] = slot
        theirs_slots[slot].extend(run)

    for left, right, run in mine_runs:
        slot = _resolve_unambiguous_slot(left, right, skel_pos, len(skeleton))
        need(slot is not None, "内容顺序同时被修改", 409)
        for item_id in run:
            if item_id in both_added and theirs_shared_slot.get(item_id) != slot:
                need(False, "内容顺序同时被修改", 409)
        mine_slots[slot].extend(run)

    slot_runs = []
    for slot in range(len(skeleton) + 1):
        merged_slot = _merge_slot_sequences(theirs_slots[slot], mine_slots[slot])
        need(merged_slot is not None, "内容顺序同时被修改", 409)
        slot_runs.append(merged_slot)

    out = []
    seen = set()
    expected = surviving_base | theirs_added | mine_added
    for idx, base_id in enumerate(skeleton):
        for added_id in slot_runs[idx]:
            if added_id not in seen:
                out.append(added_id)
                seen.add(added_id)
        if base_id not in seen:
            out.append(base_id)
            seen.add(base_id)
    for added_id in slot_runs[len(skeleton)]:
        if added_id not in seen:
            out.append(added_id)
            seen.add(added_id)

    need(len(out) == len(expected) and seen == expected, "内容顺序同时被修改", 409)
    return out


def revise(source, edits):
    """Apply non-overlapping suggestions to displayed text, preserving surrounding marks."""
    original = Runs(source)
    body = "".join(original.content)
    swaps = []
    from .anchors import locate

    for quote, replacement, *position in edits:
        start = locate(body, quote, position[0] if position else None)
        need(start is not None and (not position or start == position[0]), "原文已变化或选区不唯一", 409)
        swaps.append((start, start + len(quote), replacement))
    edge = len(body)
    for start, end, replacement in sorted(swaps, reverse=True):
        need(end <= edge, "多条建议修改了同一处文字，请逐条处理", 409)
        edge = start
        common = original.attrs[start].copy() if start < end else {}
        for attrs in original.attrs[start + 1 : end]:
            for k in list(common):
                other = attrs.get(k)
                if other == common[k]:
                    continue
                if isinstance(other, str) and isinstance(common[k], str) and ("\x1f" in common[k] or "\x1f" in other):
                    shared = []
                    for x, y in zip(common[k].split("\x1f"), other.split("\x1f")):
                        if x == y:
                            shared.append(x)
                        else:
                            break
                    if shared:
                        common[k] = "\x1f".join(shared)
                        continue
                common.pop(k)
        original.content[start:end] = list(replacement)
        original.attrs[start:end] = [common.copy() for _ in replacement]
    result = []
    for chars, attrs in original.runs(0, len(original.content)):
        _emit_run(result, chars, attrs)
    return "".join(result)
