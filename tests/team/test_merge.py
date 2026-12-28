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
