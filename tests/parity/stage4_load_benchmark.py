"""Stage 4 Parity Suite: Large-Workspace Cold vs Warm Sync & Concurrent Write Load Benchmark.

100% black-box HTTP benchmark so Python Team Edition and Rust Team Edition are measured
under identical wire payloads, batching, and client concurrency.
"""

from __future__ import annotations

import concurrent.futures
import copy
import math
import time
from collections.abc import Callable
from typing import Any

from .client import TeamClient, make_block, make_page, uid

PW = uid(32)


def _pct(samples_ms: list[float], q: float) -> float:
    if not samples_ms:
        return 0.0
    s = sorted(samples_ms)
    idx = max(0, min(len(s) - 1, math.ceil(q * len(s)) - 1))
    return round(s[idx], 2)


def run_stage4(
    base_url: str,
    ctx: dict[str, Any],
    record: Callable[[str, str, Callable[[], dict[str, Any] | None]], None],
    *,
    scale_pages: int = 1000,
    concurrent_clients: int = 4,
    write_rounds: int = 10,
) -> None:
    owner: TeamClient = ctx["owner"]

    def s4_01():
        # Seed `scale_pages` pages via standard batched commits (pure HTTP, works on both Py & Rust!)
        st = owner.sync()
        hub = make_page("Load Test Hub")
        hub["blocks"] = [make_block("text", f"Slot {i}") for i in range(concurrent_clients)]
        _, st = owner.commit(st, pages={hub["id"]: hub}, expected=200, label="load-hub")
        hub_id = hub["id"]

        t_seed0 = time.perf_counter()
        batch_size = 200
        created = 0
        while created < scale_pages:
            chunk = min(batch_size, scale_pages - created)
            batch_pages = {}
            for i in range(chunk):
                idx = created + i
                p = make_page(f"Load Note {idx}", parent=hub_id, text=f"Sample content row {idx}. " * 12)
                batch_pages[p["id"]] = p
            _, st = owner.commit(st, pages=batch_pages, expected=200, label=f"seed-{created}")
            created += chunk
        seed_ms = round((time.perf_counter() - t_seed0) * 1000, 1)

        # Measure 1: Cold Full Sync (bytes + latency)
        full_times = []
        full_bytes = 0
        for _ in range(3):
            t0 = time.perf_counter()
            r = owner.http.post(
                "/api/team",
                json={"action": "sync"},
                headers=owner._headers(),
            )
            dt = (time.perf_counter() - t0) * 1000
            assert r.status_code == 200
            full_times.append(dt)
            full_bytes = len(r.content)
            st = r.json()
            assert sum(p.get("parent") == hub_id for p in st["doc"]["pages"].values()) == scale_pages

        # Measure 2: Warm Incremental Sync (since=rev, access=access) -> proves delta bandwidth win!
        warm_times = []
        warm_bytes = 0
        for _ in range(5):
            t0 = time.perf_counter()
            r = owner.http.post(
                "/api/team",
                json={"action": "sync", "since": st["rev"], "access": st["access"]},
                headers=owner._headers(),
            )
            dt = (time.perf_counter() - t0) * 1000
            assert r.status_code == 200
            warm_times.append(dt)
            warm_bytes = len(r.content)
            j = r.json()
            assert j["full"] is False and len(j["doc"]["pages"]) == 0

        # Measure 3: Single-client page write latency
        single_writes = []
        for r_idx in range(write_rounds):
            p_copy = copy.deepcopy(st["doc"]["pages"][hub_id])
            p_copy["blocks"][0]["html"] = f"Single write {r_idx}"
            t0 = time.perf_counter()
            _, st_delta = owner.commit(st, pages={hub_id: p_copy}, expected=200, label=f"sw-{r_idx}")
            single_writes.append((time.perf_counter() - t0) * 1000)
            st["rev"] = st_delta["rev"]
            st["versions"]["pages"].update(st_delta["versions"]["pages"])
            st["doc"]["pages"][hub_id] = st_delta["doc"]["pages"][hub_id]

        # Measure 4: N-client concurrent disjoint-block writes on shared hub page!
        workers: list[TeamClient] = [owner]
        try:
            for i in range(1, concurrent_clients):
                _, inv = owner.team("invite", expected=200, kind="member")
                w = owner.clone_anonymous()
                uname = f"load_u{i}_{uid(4)}"
                w.team(
                    "join", expected=200, username=uname, name=f"Load {i}", password=PW, invite=inv["code"]
                )
                w_st = w.sync()
                owner.team("grant", expected=200, page=hub_id, target=w_st["user"]["id"], role=4)
                workers.append(w)

            # Sync each worker to latest shared state
            w_states = [w.sync() for w in workers]
            conc_writes: list[float] = []
            last_rev, last_access = w_states[0]["rev"], w_states[0]["access"]

            def worker_write(slot: int, rnd: int) -> float:
                w = workers[slot]
                ws = w_states[slot]
                p_mut = copy.deepcopy(ws["doc"]["pages"][hub_id])
                p_mut["blocks"][slot]["html"] = f"Slot{slot}-Round{rnd}"
                t0 = time.perf_counter()
                _, res = w.commit(ws, pages={hub_id: p_mut}, expected=200, label=f"cw-{slot}-{rnd}")
                dt = (time.perf_counter() - t0) * 1000
                ws["rev"] = res["rev"]
                ws["versions"]["pages"].update(res["versions"]["pages"])
                if hub_id in res["doc"]["pages"]:
                    ws["doc"]["pages"][hub_id] = res["doc"]["pages"][hub_id]
                return dt

            with concurrent.futures.ThreadPoolExecutor(max_workers=concurrent_clients) as pool:
                for rnd in range(write_rounds):
                    futs = [pool.submit(worker_write, slot, rnd) for slot in range(concurrent_clients)]
                    for f in futs:
                        conc_writes.append(f.result())

                    # Validate each round independently, outside the timed writes.
                    snapshot = owner.sync(since=last_rev, access=last_access)
                    last_rev, last_access = snapshot["rev"], snapshot["access"]
                    blocks = snapshot["doc"]["pages"][hub_id]["blocks"]
                    expected = [f"Slot{i}-Round{rnd}" for i in range(concurrent_clients)]
                    assert [b["html"] for b in blocks] == expected, f"Concurrent edits lost at round {rnd}"
            final_hub = owner.sync()["doc"]["pages"][hub_id]
            assert [b["html"] for b in final_hub["blocks"]] == expected
        finally:
            for w in workers[1:]:
                w.close()

        return {
            "scale_pages": scale_pages,
            "seed_ms": seed_ms,
            "cold_full_sync_bytes": full_bytes,
            "cold_full_sync_p50_ms": _pct(full_times, 0.5),
            "warm_delta_sync_bytes": warm_bytes,
            "warm_delta_sync_p50_ms": _pct(warm_times, 0.5),
            "bandwidth_reduction_pct": round((1 - warm_bytes / max(1, full_bytes)) * 100, 3),
            "single_write_p50_ms": _pct(single_writes, 0.5),
            "single_write_p95_ms": _pct(single_writes, 0.95),
            "concurrent_clients": concurrent_clients,
            "concurrent_write_p50_ms": _pct(conc_writes, 0.5),
            "concurrent_write_p95_ms": _pct(conc_writes, 0.95),
            "concurrent_write_max_ms": _pct(conc_writes, 1.0),
            "checked_rounds": write_rounds,
            "zero_data_loss": True,
        }

    record(
        "S4-01",
        f"Load & Concurrency ({scale_pages} pages, {concurrent_clients} concurrent writers x {write_rounds} rounds)",
        s4_01,
    )
