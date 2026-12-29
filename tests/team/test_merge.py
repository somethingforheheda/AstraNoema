"""Focused JSON three-way merge regressions, no server fixture needed."""

import pytest

from team.core import Problem
from team.rich import merge


def test_opposing_date_edits_conflict_without_blocking_independent_columns():
    def record(start="2026-06-10", end="2026-06-15", note=""):
        return {"props": {"due": {"start": start, "end": end}, "note": note}}

    base = record()
    left, right = record(start="2026-06-14"), record(end="2026-06-12")
    assert merge(base, left, record(note="other")) == record(start="2026-06-14", note="other")
    assert merge(base, left, left) == left
    for local, remote in [(left, right), (right, left)]:
        with pytest.raises(Problem) as conflict:
            merge(base, local, remote)
        assert conflict.value.status == 409
        assert conflict.value.details["path"] == "props.due"


@pytest.mark.parametrize("number,flag", [(0, False), (1, True)])
def test_concurrent_checkbox_conversion_keeps_independent_edits(number, flag):
    def record(value, title="original"):
        return {"title": title, "props": {"switch": value}}

    base = record(number)
    mine = record(number, "edited")
    theirs = record(flag)
    for local, remote in [(mine, theirs), (theirs, mine)]:
        result = merge(base, local, remote)
        assert result["title"] == "edited"
        assert result["props"]["switch"] is flag
    reverted = merge(theirs, record(flag, "renamed"), base)
    assert type(reverted["props"]["switch"]) is int
    assert reverted["props"]["switch"] == number
    with pytest.raises(Problem) as conflict:
        merge(base, record(1 - number), theirs)
    assert conflict.value.status == 409
    assert conflict.value.details["path"] == "props.switch"


def test_merge_nested_json_types_and_absence():
    def nested(v):
        return {"blocks": [{"id": "b", "cells": [[v, None]]}]}

    assert merge(nested(0), nested(0.0), nested(False))["blocks"][0]["cells"][0][0] is False
    assert merge(nested(1), nested(True), nested(1.0))["blocks"][0]["cells"][0][0] is True
    assert merge({"x": None}, {}, {"x": None}) == {}
    assert merge({}, {"x": None}, {}) == {"x": None}
    assert merge({"a": 1, "b": 0.0}, {"b": 0, "a": 1.0}, {"a": 2}) == {"a": 2}
    for base, mine, theirs in (
        (nested(None), nested(1), nested(True)),
        ([], [{"id": 0}], [{"id": False}]),
        ([{"id": "b"}], [{"id": {}}], [{"id": "b", "html": "edited"}]),
        ({"x": None}, {}, {"x": False}),
        ({"x": False}, {}, {"x": 0}),
        ({}, {"x": False}, {"x": 0.0}),
    ):
        with pytest.raises(Problem) as conflict:
            merge(base, mine, theirs)
        assert conflict.value.status == 409


@pytest.mark.parametrize("key", ["updated", "seq"])
def test_counter_merge_does_not_treat_booleans_as_integers(key):
    assert merge({key: 0}, {key: 2}, {key: 3}) == {key: 3}
    with pytest.raises(Problem) as conflict:
        merge({key: 0}, {key: 1}, {key: False})
    assert conflict.value.status == 409


def test_simple_tables_merge_independent_cells_only_with_the_same_layout():
    def page(cells, **kwargs):
        return {"blocks": [dict(id="t", type="table", cells=cells, **kwargs)]}

    base = page([["X", "Y"], ["A", "B"]])
    left = page([["<b>First</b>", "Y"], ["A", "B"]])
    right = page([["X", "Y"], ["A", "Last"]])
    expected = page([["<b>First</b>", "Y"], ["A", "Last"]])
    assert merge(base, left, right) == merge(base, right, left) == expected
    for other, path in [
        (page([["Other", "Y"], ["A", "B"]]), "cells.0.0"),
        (page([["X", "Y"]]), "cells"),
        (page([["X", "Y"], ["A", "Last"]], merges=[dict(top=0, bottom=0, left=0, right=1)]), "cells"),
    ]:
        with pytest.raises(Problem) as conflict:
            merge(base, left, other)
        assert conflict.value.status == 409
        assert conflict.value.details["path"] == "blocks.items.t." + path


def test_newly_collapsed_lane_promotes_nested_columns_and_preserves_inserts():
    original = [dict(id="a", columns="outer", side=0), dict(id="b", columns="outer", side=1)]
    base = dict(blocks=original)
    left = dict(blocks=[dict(id="a")])
    new = dict(id="c", columns="outer", side=0, columnRatio=25, html="keep")
    inner = [dict(id=bid, columns="outer", side=0, columnPath=[dict(id="inner", side=i, widths=[1, 2])])
             for i, bid in enumerate(("d", "e"))]
    right = dict(blocks=[original[0], new, *inner, original[1]])
    expected = dict(blocks=[dict(id="a"), dict(id="c", html="keep"),
                            dict(id="d", columns="inner", side=0, columnWidths=[1, 2]),
                            dict(id="e", columns="inner", side=1, columnWidths=[1, 2])])
    assert merge(base, left, right) == merge(base, right, left) == expected
    assert new["columns"] == "outer" and inner[0]["columnPath"][0]["side"] == 0


def test_inline_math_remains_atomic_between_two_independent_edits():
    from team.rich import Runs, concurrent

    equation = r'<span data-bl-equation="1" contenteditable="false">\frac{a}{b}</span>'
    base = "left " + equation + " right"
    assert concurrent(base, "A" + base, base + "B") == "A" + base + "B"
    plain = Runs('<span contenteditable="false">ordinary</span>')
    assert "contenteditable" not in str(plain.attrs)


@pytest.mark.parametrize("field", ["order", "templates", "favorites", "hidden", "columnOrder"])
def test_large_order_reuses_base_membership_and_keeps_independent_insertions(field):
    class Order(list):
        scanned = 0

        def __contains__(self, item):
            self.scanned += 1
            return super().__contains__(item)

    base = Order(f"row{i}" for i in range(2048))
    left = [base[0], "after-first", *base[1:]]
    right = [*base[:-1], "before-last", base[-1]]
    want = [base[0], "after-first", *base[1:-1], "before-last", base[-1]]
    assert merge({field: base}, {field: left}, {field: right}) == {field: want}
    assert base.scanned == 0

    # A removed row cannot be restored by a concurrent insertion.
    left = [*base[:5], *base[6:]]
    assert merge({field: base}, {field: left}, {field: right})[field] == [*left[:-1], "before-last", left[-1]]
    assert base.scanned == 0
