"""Keep a text discussion attached to a block and to the selected occurrence.

Offsets count Unicode code points. The browser converts to UTF-16 only when
building DOM Ranges. Never guess another occurrence after an overlapping edit.
"""

from difflib import SequenceMatcher

from notebook_api import text_of

from .core import need
from .inline_refs import MARK


def locate(body, quote, start=None):
    if not quote:
        return None
    if type(start) == int and 0 <= start <= len(body) and body.startswith(quote, start):
        return start
    first = body.find(quote)
    if first >= 0 and body.find(quote, first + 1) < 0:
        return first
    return None


def shift(old, new, start, quote):
    """Rebase through a disjoint change. A changed selection becomes detached."""
    if start is None or not old.startswith(quote, start):
        return None
    end = start + len(quote)
    if old == new:
        return start
    if old.startswith(new) and len(new) >= end:
        return start
    if new.startswith(old):
        return start
    if old.endswith(new) or new.endswith(old):
        moved = start + len(new) - len(old)
        if moved >= 0 and new.startswith(quote, moved):
            return moved
        return None
    if new[:end] == old[:end]:
        return start
    moved = start + len(new) - len(old)
    if moved >= 0 and new[moved:] == old[start:]:
        return moved
    if max(len(old), len(new)) > 200000:
        return None
    for a, b, size in SequenceMatcher(None, old, new, autojunk=len(old) > 1600).get_matching_blocks():
        if a <= start and end <= a + size:
            return b + (start - a)
    return None


def create_anchor(db, cid, pid, bid, quote, start, projected):
    from .workspace import raw

    visible = text_of(projected.get("html", ""))
    start = locate(visible, quote, start)
    need(start is not None, "无法定位这段文字，请重新选中原文", 409)
    source = next(b for b in raw(db, "pages", pid)["blocks"] if b["id"] == bid)
    index = shift(visible, text_of(source.get("html", "")), start, quote)
    need(index is not None, "受保护的内容无法添加引用，请调整选区", 409)
    db.execute("INSERT INTO anchors VALUES(?,?,?,?)", (cid, pid, bid, index))


def _slot(b):
    return (
        b.get("columns"),
        b.get("side", 0),
        b.get("depth", 0),
        [(s["id"], s["side"]) for s in b.get("columnPath") or []],
    )


def segments(blocks, index, start, quote):
    """A quote spanning physical paragraphs still has a single logical start.

    Only follow consecutive text in the very same lane. Do not search nearby
    blocks for a matching suffix, even when the original was deleted.
    """
    first = blocks[index]
    parts = []
    for block in blocks[index : index + 64]:
        body = text_of(block.get("html", ""))
        length = min(len(body) - start, len(quote))
        if length <= 0 or body[start : start + length] != quote[:length]:
            return []
        if (parts or length < len(quote)) and (block["type"] != "text" or _slot(block) != _slot(first)):
            return []
        parts.append({"bid": block["id"], "offset": start, "length": length})
        if length == len(quote):
            return parts
        quote = quote[length:]
        start = 0
    return []


def _boundary(before, after):
    """Prove a lossless split or join from the persistent ID order and text."""
    delta = abs(len(before) - len(after))
    if not 1 <= delta < 64:
        return None
    split = len(before) < len(after)
    short, long = (before, after) if split else (after, before)
    edge = next((i for i, b in enumerate(short) if long[i]["id"] != b["id"]), len(short))
    if not edge or any(short[i]["id"] != long[i + delta]["id"] for i in range(edge, len(short))):
        return None
    block = short[edge - 1]
    run = long[edge - 1 : edge + delta]
    if block["type"] != "text" or any(b["type"] != "text" or _slot(b) != _slot(block) for b in run):
        return None
    texts = [text_of(b.get("html", "")) for b in run]
    if "".join(texts) != text_of(block.get("html", "")):
        return None
    return split, {b["id"]: len(body) for b, body in zip(run, texts)}


def _follow(before, after, first, last, change, bid, start, quote):
    if bid not in first:
        return None
    parts = segments(before, first[bid], start, quote)
    if not parts:
        return None
    split, lengths = change or (False, {})
    if bid in lengths:
        if split:
            for target, size in lengths.items():
                if start < size:
                    bid = target
                    break
                start -= size
            else:
                return None
        else:
            for block, size in lengths.items():
                if block == bid:
                    break
                start += size
            bid = next(iter(lengths))
    elif bid in last:
        old = text_of(before[first[bid]].get("html", ""))
        new = text_of(after[last[bid]].get("html", ""))
        length = parts[0]["length"]
        # A truncated repeated suffix may also be the surviving prefix. An
        # unproven structural change cannot transfer it to that earlier copy.
        if old.startswith(new) and start + length > len(new):
            return None
        start = shift(old, new, start, quote[:length])
        if start is None:
            return None
    else:
        return None
    moved = segments(after, last[bid], start, quote)

    # Compare the covered IDs as well as the text. An identical replacement
    # paragraph must not inherit the removed paragraph's annotation.
    def lineage(span):
        ids = []
        for part in span:
            key = part["bid"]
            if key in lengths:
                key = next(iter(lengths))
            if not ids or ids[-1] != key:
                ids.append(key)
        return ids

    return (bid, start) if lineage(parts) == lineage(moved) else None


def update_anchors(db, pid, old, new):
    before, after = old["blocks"], new["blocks"]
    entries = db.execute(
        """SELECT a.cid,a.bid,a.pos,d.quote,d.proposal FROM anchors a JOIN discussion d ON d.id=a.cid
               WHERE a.pid=? AND (a.pos IS NOT NULL OR (? AND d.proposal IS NOT NULL))""",
        (pid, len(before) > len(after)),
    ).fetchall()
    if not entries:
        return
    first = {b["id"]: i for i, b in enumerate(before)}
    last = {b["id"]: i for i, b in enumerate(after)}
    change = _boundary(before, after)
    for cid, bid, start, quote, proposal in entries:
        if start is None:
            # Undoing a split can remove a now-stale proposal's block. Keep
            # its discussion on the verified survivor, never infer a position.
            if not change or change[0] or bid not in change[1]:
                continue
            target, pos = next(iter(change[1])), None
        else:
            moved = _follow(before, after, first, last, change, bid, start, quote)
            target, pos = moved or (bid, None)
            # Follow the discussion, but expire suggestions that changed blocks.
            if proposal and pos is not None and (
                target != bid or not text_of(after[last[bid]].get("html", "")).startswith(quote, pos)
            ):
                pos = None
        if target != bid:
            db.execute(
                "UPDATE discussion SET bid=? WHERE pid=? AND (id=? OR (parent=? AND quote=''))",
                (target, pid, cid, cid),
            )
        if target != bid or start != pos:
            db.execute("UPDATE anchors SET bid=?,pos=? WHERE cid=?", (target, pos, cid))


def position(visible, row, original=None):
    quote = row["quote"]
    if not quote:
        return None
    if row["anchored"] and row["pos"] is None:
        return None
    shown = visible.get("html", "")
    if MARK in shown:
        text = text_of(shown)
        if original:
            body = text_of(original.get("html", ""))
            if row["pos"] is None or locate(body, quote) != row["pos"]:
                return None
            return shift(body, text, row["pos"], quote)
        return locate(text, quote)
    if row["anchored"]:
        return row["pos"] if text_of(shown).startswith(quote, row["pos"]) else None
    return locate(text_of(shown), quote)
