"""Keep a text discussion attached to a block and to the selected occurrence.

Offsets count Unicode code points. The browser converts to UTF-16 only when
building DOM Ranges. Never guess another occurrence after an overlapping edit.
"""

from difflib import SequenceMatcher

from notebook_api import text_of

from .core import need
from .inline_refs import MARK, Spans, hidden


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


def _quote_offset(scope, html, visible, start, quote, *, from_visible):
    """Map only a complete selection in an unchanged, visible run.

    The hidden label and the placeholder may have the same text. Neither
    searching for a duplicate nor diffing the two strings proves its identity.
    """
    private = hidden(scope, html)
    if not private or MARK in html.lower() or not quote or type(start) is not int:
        return None
    raw = text_of(html)
    previous = raw_at = shown_at = 0
    selected = None
    for first, end, label in [*private, (len(html), len(html), "")]:
        common = text_of(html[previous:first])
        protected = text_of(html[first:end])
        if not raw.startswith(common + protected, raw_at) or not visible.startswith(common + label, shown_at):
            return None
        source, target = (shown_at, raw_at) if from_visible else (raw_at, shown_at)
        if source <= start < source + len(common):
            local = start - source
            if not common.startswith(quote, local):
                return None
            selected = target + local
        previous = end
        raw_at += len(common) + len(protected)
        shown_at += len(common) + len(label)
    return selected if raw_at == len(raw) and shown_at == len(visible) else None


def create_anchor(scope, cid, pid, bid, quote, start, projected):
    from .workspace import raw

    db = scope.db
    shown = projected.get("html", "")
    visible = text_of(shown)
    requested = start
    start = locate(visible, quote, start)
    need(start is not None, "无法定位这段文字，请重新选中原文", 409)
    source = next(b for b in raw(db, "pages", pid)["blocks"] if b["id"] == bid)
    if MARK in shown:
        need(
            requested is None or (type(requested) is int and requested == start),
            "选区已更新，请重新选择",
            409,
        )
        index = _quote_offset(scope, source.get("html", ""), visible, start, quote, from_visible=True)
    else:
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


def _quote_references(blocks, indices, parts):
    """The same text without the original reference isn't the original quotation."""
    found = []
    consumed = 0
    for part in parts:
        html = blocks[indices[part["bid"]]].get("html", "")
        if "<" in html:
            offset = part["offset"]
            previous = at = 0
            for first, end, _ in Spans(html, all_refs=True).matches:
                at += len(text_of(html[previous:first]))
                if at >= offset + part["length"]:
                    break
                carrier = html[first:end]
                stop = at + len(text_of(carrier))
                if stop > offset:
                    found.append((consumed + at - offset, carrier))
                previous, at = end, stop
        consumed += part["length"]
    return found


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

    if lineage(parts) != lineage(moved):
        return None
    original = before[first[parts[0]["bid"]]]
    if (len(parts) > 1 or len(moved) > 1 or original.get("html") != after[last[bid]].get("html")) and (
        _quote_references(before, first, parts) != _quote_references(after, last, moved)
    ):
        return None
    return bid, start


def update_anchors(db, pid, old, new):
    before, after = old["blocks"], new["blocks"]
    entries = db.execute(
        """SELECT a.cid,a.bid,a.pos,d.quote,d.proposal FROM anchors a JOIN discussion d ON d.id=a.cid
               WHERE a.pid=? AND (a.pos IS NOT NULL OR ?)""",
        (pid, len(before) > len(after)),
    ).fetchall()
    if not entries:
        return
    first = {b["id"]: i for i, b in enumerate(before)}
    last = {b["id"]: i for i, b in enumerate(after)}
    change = _boundary(before, after)
    for cid, bid, start, quote, proposal in entries:
        if start is None:
            # A proven join can move any detached thread to its surviving
            # block. Neither a quote nor a suggestion regains a position.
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


def position(scope, visible, row, original):
    quote = row["quote"]
    if not quote:
        return None
    if row["anchored"] and row["pos"] is None:
        return None
    shown = visible.get("html", "")
    if MARK in shown:
        if not original:
            return None
        return _quote_offset(scope, original.get("html", ""), text_of(shown), row["pos"], quote, from_visible=False)
    if row["anchored"]:
        return row["pos"] if text_of(shown).startswith(quote, row["pos"]) else None
    return locate(text_of(shown), quote)
