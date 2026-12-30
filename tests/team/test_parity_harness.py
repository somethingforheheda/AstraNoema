"""The parity CLI must fail if a check silently disappears or differs."""

from copy import deepcopy

from tests.parity.run_parity import CONTRACT, compare


def runs():
    first = {
        "label": "first run",
        "cases": [
            {"id": key, "status": "PASS", "detail": dict.fromkeys(fields, True)}
            for key, fields in CONTRACT.items()
        ],
    }
    return [first, {**deepcopy(first), "label": "repeat"}]


def test_parity_validates_both_case_sets_and_stable_values():
    stages = {1, 2, 3, 4}
    reports = runs()
    assert not compare(reports, stages)
    reports[0]["cases"].pop()
    reports[1]["cases"].pop(0)
    issues = compare(reports, stages)
    assert len(issues) == 2 and any("S1-01" in i for i in issues) and any("S4-01" in i for i in issues)
    reports = runs()
    reports[0]["cases"].append(reports[0]["cases"][0])
    reports[1]["cases"][0]["detail"]["partBytes"] = 1
    assert len(compare(reports, stages)) == 2
    reports = runs()
    reports[0]["cases"][0]["detail"].clear()
    assert any("missing response field" in i for i in compare(reports, stages))


def test_parity_skip_requires_both_profiles_and_explicit_opt_in():
    stages = {1, 2, 3, 4}
    reports = runs()
    for report in reports:
        case = next(r for r in report["cases"] if r["id"] == "S2-04")
        case.update(status="SKIP", detail={})
        assert compare(reports, stages)
        if report is reports[0]:
            assert compare(reports, stages, allow_no_mcp=True)
    assert not compare(reports, stages, allow_no_mcp=True)
    reports[0]["cases"][0].update(status="SKIP", detail={})
    assert compare(reports, stages, allow_no_mcp=True)
