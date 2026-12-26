"""Check the public HTTP/WS contracts using isolated Python and Rust services.

python -m tests.parity.run_parity --spawn-both --scale-pages 5000 --out .local/parity.json
External targets must be fresh disposable loopback services. The suite writes test data.
"""

from __future__ import annotations

import argparse
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import traceback
from collections.abc import Callable
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tests.parity.client import TeamClient
from tests.parity.stage1_core_auth_api import PW, run_stage1
from tests.parity.stage2_realtime_share_mcp import run_stage2
from tests.parity.stage3_ai_service import run_stage3
from tests.parity.stage4_load_benchmark import run_stage4

ROOT = Path(__file__).resolve().parents[2]
# Compare stable observable fields, excluding random identifiers, timings and ports.
CONTRACT = {
    "S1-01": ("partBytes",),
    "S1-02": ("csrf_and_logout_enforced",),
    "S1-03": ("rbac_checks",),
    "S1-04": ("full",),
    "S1-05": ("noop_pages", "incremental", "stale_access_full"),
    "S1-06": ("merged_blocks", "duplicate", "same_field_conflict"),
    "S1-07": ("chunked_bytes",),
    "S1-08": ("only_assigned_and_readonly_enforced",),
    "S1-09": ("inheritance_and_requests",),
    "S1-10": ("sidebar_version", "portrait_ok"),
    "S2-01": ("isolation_and_revocation",),
    "S2-02": ("presence_ok", "sync_event_ok", "cross_origin_rejected"),
    "S2-03": ("tool_count",),
    "S2-04": ("remote_mcp_enabled", "challenge"),
    "S2-05": ("suggestion_accepted", "reminder_and_audit_ok"),
    "S3-01": ("owner_skill_isolated",),
    "S3-02": ("ai_policy_enforced", "live_block_conflict_409"),
    "S3-03": ("unknown_approve_status", "cross_user_ai_write_blocked"),
    "S3-04": ("secret_redacted_and_isolated",),
    "S4-01": ("scale_pages", "concurrent_clients", "checked_rounds", "zero_data_loss"),
}


def compare(runs, stages, allow_no_mcp=False):
    expected = {key for key in CONTRACT if int(key[1]) in stages}
    issues = []
    baseline = {}
    for run in runs:
        seen = set()
        for case in run["cases"]:
            key = case["id"]
            status = case["status"]
            reason = ""
            if key not in expected or key in seen:
                reason = "unexpected or duplicate case"
            elif status == "SKIP" and key == "S2-04" and allow_no_mcp:
                pass  # Both backends must still agree.
            elif status != "PASS":
                reason = status
            elif not all(field in case["detail"] for field in CONTRACT[key]):
                reason = "missing response field"
            seen.add(key)
            if not reason:
                value = [status, *[case["detail"].get(k) for k in CONTRACT[key]]]
                normalized = json.dumps(value, sort_keys=True)
                if baseline.setdefault(key, normalized) != normalized:
                    reason = "response mismatch"
            if reason:
                issues.append(f"{run['label']} {key}: {reason}")
        issues.extend(f"{run['label']} {k}: missing case" for k in sorted(expected - seen))
    return issues


@contextmanager
def ephemeral(backend: str, data_dir: Path):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    if backend == "rust":
        binary = Path(os.environ.get("BOUNDLESS_TEAM_BIN", ROOT / "rust/target/release/boundless-team"))
        cmd = [str(binary.resolve()), "--root", str(ROOT), "--ai-python", sys.executable]
    else:
        cmd = [sys.executable, "-B", "-m", "team"]
    env = os.environ.copy()
    for k in ("BOUNDLESS_VAULT_KEY", "BOUNDLESS_AI_URL", "BOUNDLESS_REMOTE_MCP"):
        env.pop(k, None)
    proc = subprocess.Popen(
        [*cmd, "--data", str(data_dir), "--port", str(port)], cwd=ROOT, stdout=subprocess.DEVNULL, env=env
    )
    url = f"http://127.0.0.1:{port}"
    try:
        with httpx.Client(trust_env=False, timeout=2) as client:
            for _ in range(180):
                if proc.poll() is not None:
                    raise RuntimeError(f"{backend} exited during startup")
                try:
                    res = client.get(url + "/mode.json")
                    if res.status_code == 200:
                        if backend == "rust":
                            assert res.headers.get("X-Boundless-Engine") == "rust"
                        break
                except httpx.ConnectError:
                    pass
                time.sleep(0.1)
            else:
                raise TimeoutError(backend)
        yield url
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=20)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
                raise


def run_suite_against(
    label: str,
    base_url: str,
    stages: set[int],
    *,
    scale_pages: int,
    concurrent_clients: int,
    write_rounds: int,
) -> dict[str, Any]:
    results: list[dict[str, Any]] = []

    def record(case_id: str, title: str, fn: Callable[[], dict[str, Any] | None]) -> None:
        t0 = time.perf_counter()
        try:
            detail = fn() or {}
            status = "SKIP" if detail.get("skipped") else "PASS"
            err = ""
        except Exception as exc:  # noqa: BLE001 - record all failed checks before exiting nonzero
            status = "FAIL"
            detail = {}
            err = f"{type(exc).__name__}: {exc}\n{traceback.format_exc(limit=4)}"
        ms = round((time.perf_counter() - t0) * 1000, 1)
        results.append(
            {"id": case_id, "title": title, "status": status, "ms": ms, "detail": detail, "error": err}
        )
        mark = {"PASS": "✅", "SKIP": "⏭️", "FAIL": "❌"}[status]
        print(f"  [{label}] {mark} {case_id} ({ms:.1f} ms) — {title}")
        if status == "FAIL":
            print(f"      ERROR: {err.splitlines()[0]}")

    ctx: dict[str, Any] = {}
    try:
        # Stage 1 always establishes owner/member/shared_pid needed by later stages
        ctx = run_stage1(base_url, record)
        if 2 in stages and ctx.get("owner") and ctx.get("member") and ctx.get("shared_pid"):
            run_stage2(base_url, ctx, record)
        if 3 in stages and ctx.get("owner") and ctx.get("member") and ctx.get("home_pid"):
            run_stage3(base_url, ctx, record)
        if 4 in stages and ctx.get("owner"):
            run_stage4(
                base_url,
                ctx,
                record,
                scale_pages=scale_pages,
                concurrent_clients=concurrent_clients,
                write_rounds=write_rounds,
            )
    finally:
        for k in ("owner", "member", "guest"):
            c = ctx.get(k)
            if c is not None:
                c.close()

    passed = sum(1 for r in results if r["status"] == "PASS")
    skipped = sum(1 for r in results if r["status"] == "SKIP")
    failed = sum(1 for r in results if r["status"] == "FAIL")
    return {
        "label": label,
        "summary": {"total": len(results), "passed": passed, "skipped": skipped, "failed": failed},
        "cases": results,
    }


def check_restart(url, size, clients, rounds):
    with TeamClient(url) as owner:
        owner.team("login", username="parity_owner", password=PW)
        pages = owner.sync()["doc"]["pages"]
        (hub,) = [p for p in pages.values() if p["title"] == "Load Test Hub"]
        assert sum(p.get("parent") == hub["id"] for p in pages.values()) == size
        assert [b["html"] for b in hub["blocks"]] == [f"Slot{i}-Round{rounds - 1}" for i in range(clients)]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--spawn-python", action="store_true")
    group.add_argument("--spawn-both", action="store_true")
    group.add_argument("--target")
    group.add_argument("--py")
    parser.add_argument("--rs")
    parser.add_argument("--stages", default="1,2,3,4")
    parser.add_argument("--scale-pages", type=int, default=1000)
    parser.add_argument("--clients", type=int, default=4)
    parser.add_argument("--rounds", type=int, default=10)
    parser.add_argument("--allow-no-mcp", action="store_true", help="Allow S2-04 skipped on both targets")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    if not __debug__:
        parser.error("Assertions are required. Do not run with -O.")
    if bool(args.py) != bool(args.rs):
        parser.error("Use --py and --rs together.")
    if min(args.scale_pages, args.clients, args.rounds) < 1:
        parser.error("Specify positive counts.")
    selected = args.stages.split(",")
    if not set(selected) <= {"1", "2", "3", "4"}:
        parser.error("Expected stages 1..4")
    # Stage 1 creates the disposable users and workspace for the other stages.
    stages = {1, *map(int, selected)}
    runs = []

    def run(label, url):
        result = run_suite_against(
            label,
            url,
            stages,
            scale_pages=args.scale_pages,
            concurrent_clients=args.clients,
            write_rounds=args.rounds,
        )
        runs.append(result)
        return result

    if args.spawn_python or args.spawn_both:
        for label in ["python", "rust"] if args.spawn_both else ["python"]:
            with tempfile.TemporaryDirectory(prefix="team-parity-") as tmp:
                path = Path(tmp)
                with ephemeral(label, path) as url:
                    result = run(label, url)
                if 4 in stages and not result["summary"]["failed"]:
                    with ephemeral(label, path) as url:
                        check_restart(url, args.scale_pages, args.clients, args.rounds)
                    result["restart"] = "PASS"
    else:
        targets = [("target", args.target)] if args.target else [("python", args.py), ("rust", args.rs)]
        for label, url in targets:
            parsed = urlsplit(url)
            if (
                parsed.scheme != "http"
                or parsed.hostname not in {"127.0.0.1", "localhost"}
                or parsed.path not in {"", "/"}
                or parsed.query
                or parsed.fragment
                or parsed.username
                or parsed.password
                or not parsed.port
            ):
                parser.error("Use a fresh loopback instance with an explicit port.")
            run(label, url.rstrip("/"))
    issues = compare(runs, stages, args.allow_no_mcp)
    for issue in issues:
        print("DIFF", issue)
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(
            json.dumps(
                {"stages": sorted(stages), "runs": runs, "parity_diffs": issues}, ensure_ascii=False, indent=2
            )
            + "\n",
            encoding="utf-8",
        )
    print("Contract issues:", len(issues))
    return int(bool(issues))


if __name__ == "__main__":
    raise SystemExit(main())
