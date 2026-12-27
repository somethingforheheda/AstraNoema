"""Secondary workspace fair polling, backlog quarantine, restart anti-replay,
deletion/revocation safety, and universal trigger requestId idempotency."""

from __future__ import annotations

import asyncio
import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import pytest
from starlette.testclient import TestClient

from lab.fake_provider import Fake
from team import automation
from team.access import Scope, account
from team.core import Site, dump, load, now, uid
from team.http import app_for

ORIGIN = "http://testserver"
PW = "sample-only-local"


def _connect(app):
    return TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN, "X-Boundless": "1"})


def _team(client, action, status=200, prefix="", **body):
    r = client.post(prefix + "/api/team", json={"action": action, **body})
    assert r.status_code == status, (r.status_code, action, prefix, r.text[:400])
    return r.json()


def _ai(client, action, status=200, prefix="", **body):
    r = client.post(prefix + "/api/ai", json={"action": action, **body})
    assert r.status_code == status, (r.status_code, action, prefix, r.text[:400])
    return r.json()


def _add_provider(client, prefix=""):
    res = _ai(
        client,
        "provider",
        prefix=prefix,
        name="fake",
        base="https://provider.example/v1",
        secret="demo-writing",
        models=["quill"],
        defaults={
            "chat": {"model": "quill"},
            "agent": {"model": "quill"},
            "audio": {"model": "whisper"},
        },
    )
    return res["providers"][0]["id"]


def _commit_page(client, prefix="", title="更新后的页面"):
    state = _team(client, "sync", prefix=prefix)
    pid = state["doc"]["home"]
    page = dict(state["doc"]["pages"][pid])
    page["title"] = title
    return _team(
        client,
        "commit",
        prefix=prefix,
        since=state["rev"],
        access=state["access"],
        versions=state["versions"],
        delta={"pages": {pid: page}},
    )


def _setup_app(tmp_path):
    site = Site(tmp_path / "team", origin=ORIGIN, lab=True)
    site.mock = Fake()
    app = app_for(site)
    owner = _connect(app)
    _team(owner, "setup", username="owner", name="Owner", password=PW)
    return site, app, owner


def _create_workspace(owner, name, icon="🧪"):
    ws = _team(owner, "workspace-create", name=name, icon=icon)
    wid = ws["id"]
    prefix = f"/w/{wid}"
    provider = _add_provider(owner, prefix=prefix)
    home = _team(owner, "sync", prefix=prefix)["doc"]["home"]
    return wid, prefix, provider, home


def _insert_legacy_agent_and_jobs(
    child_site,
    owner_id,
    page_id,
    provider_id,
    *,
    name,
    trigger,
    enabled=True,
    next_ms=None,
    routine=False,
    queued_jobs=0,
    running_jobs=0,
    stamp=None,
):
    stamp = now() if stamp is None else stamp
    agent_id = uid()
    with child_site.db(True) as db:
        prov_ver = db.execute(
            "SELECT updated FROM providers WHERE user=? AND id=?", (owner_id, provider_id)
        ).fetchone()[0]
        cfg = {
            "avatar": "classic",
            "version": "legacy-ver-" + agent_id[:6],
            "fixed": True,
            "allowEdits": False,
            "editors": [],
            "events": [],
            "dailyLimit": 30,
            "instruction": "汇总本页",
            "trigger": trigger,
            "enabled": enabled,
            "interval": 1440,
            "pages": [page_id],
            "dbs": [],
            "next": (stamp - 600_000) if next_ms is None else next_ms,
            "provider": provider_id,
            "model": "quill",
            "members": [],
            "description": "",
            "access": 1,
            "provider_ver": prov_ver,
        }
        if routine:
            cfg["routine"] = True
        db.execute(
            "INSERT INTO agents VALUES(?,?,?,?,?)",
            (agent_id, owner_id, name, dump(cfg), stamp - 10_000),
        )
        for idx in range(queued_jobs):
            db.execute(
                "INSERT INTO jobs VALUES(?,?,?,'queued','',NULL)",
                (uid(), agent_id, stamp - 5_000 + idx),
            )
        for idx in range(running_jobs):
            db.execute(
                "INSERT INTO jobs VALUES(?,?,?,'running','',NULL)",
                (uid(), agent_id, stamp - 8_000 + idx),
            )
    return agent_id


def test_legacy_secondary_backlog_quarantined_zero_model_calls_and_manual_reenable(tmp_path):
    """Pre-upgrade secondary backlog (queued jobs + enabled schedule/event agents) must NEVER auto-run."""
    site, _app, owner = _setup_app(tmp_path)
    wid_a, prefix_a, prov_a, page_a = _create_workspace(owner, "旧副空间A")
    wid_b, prefix_b, prov_b, page_b = _create_workspace(owner, "旧副空间B")
    owner_id = _team(owner, "sync", prefix=prefix_a)["user"]["id"]
    child_a = site.manager.resolve(wid_a)
    child_b = site.manager.resolve(wid_b)

    stamp = now()
    # Simulate pre-upgrade secondary workspaces: remove baseline marker and seed legacy agents & backlog jobs.
    for child in (child_a, child_b):
        with child.db(True) as db:
            db.execute("DELETE FROM meta WHERE k=?", (automation.SECONDARY_READY_KEY,))

    legacy_sched = _insert_legacy_agent_and_jobs(
        child_a,
        owner_id,
        page_a,
        prov_a,
        name="旧过期定时任务",
        trigger="schedule",
        enabled=True,
        next_ms=stamp - 3_600_000,
        routine=True,
        queued_jobs=20,  # Exceeds 16/h limit if paused jobs were wrongly counted
        running_jobs=1,
        stamp=stamp,
    )
    legacy_change = _insert_legacy_agent_and_jobs(
        child_a,
        owner_id,
        page_a,
        prov_a,
        name="旧变更触发代理",
        trigger="change",
        enabled=True,
        queued_jobs=2,
        stamp=stamp,
    )
    legacy_manual = _insert_legacy_agent_and_jobs(
        child_a,
        owner_id,
        page_a,
        prov_a,
        name="旧手动代理",
        trigger="manual",
        enabled=False,
        stamp=stamp,
    )
    legacy_future = _insert_legacy_agent_and_jobs(
        child_b,
        owner_id,
        page_b,
        prov_b,
        name="旧未来定时任务",
        trigger="schedule",
        enabled=True,
        next_ms=stamp + 300_000,
        routine=True,
        queued_jobs=1,
        stamp=stamp,
    )

    # 1. Polling primary directly MUST quarantine all pre-upgrade secondary backlog with ZERO model calls.
    for _ in range(5):
        assert automation.pickup(site) is None
    assert site.mock.calls == []

    # Verify DB quarantine state + audit trail + baseline marker.
    with child_a.db() as db:
        assert db.execute("SELECT v FROM meta WHERE k=?", (automation.SECONDARY_READY_KEY,)).fetchone()
        job_statuses = {r[0] for r in db.execute("SELECT status FROM jobs")}
        assert job_statuses == {"paused"}
        audit_row = db.execute(
            "SELECT user,action,target FROM log WHERE action='secondary-backlog-quarantine'"
        ).fetchone()
        assert audit_row and audit_row["user"] == "system"
        sched_cfg = load(db.execute("SELECT settings FROM agents WHERE id=?", (legacy_sched,)).fetchone()[0])
        change_cfg = load(db.execute("SELECT settings FROM agents WHERE id=?", (legacy_change,)).fetchone()[0])
        manual_cfg = load(db.execute("SELECT settings FROM agents WHERE id=?", (legacy_manual,)).fetchone()[0])
        assert sched_cfg["enabled"] is False
        assert sched_cfg["needsReview"] is True
        assert sched_cfg["pausedReason"] == "legacy_secondary"
        assert change_cfg["enabled"] is False
        assert change_cfg["needsReview"] is True
        assert "needsReview" not in manual_cfg

    with child_b.db() as db:
        future_cfg = load(db.execute("SELECT settings FROM agents WHERE id=?", (legacy_future,)).fetchone()[0])
        assert future_cfg["enabled"] is False and future_cfg["needsReview"] is True
        assert {r[0] for r in db.execute("SELECT status FROM jobs")} == {"paused"}

    # 2. Editing a page in ws_a must NOT fire the quarantined change agent.
    _commit_page(owner, prefix=prefix_a, title="编辑不应触发旧代理")
    assert automation.pickup(site) is None
    assert site.mock.calls == []

    # 3. Direct agent-run before explicit review/re-enable must be rejected with 422.
    _ai(owner, "agent-run", status=422, prefix=prefix_a, id=legacy_sched)
    assert site.mock.calls == []

    # 4. Stale pre-upgrade browser editor version must be rejected with 409.
    _ai(
        owner,
        "agent-save",
        status=409,
        prefix=prefix_a,
        id=legacy_sched,
        expectedVersion="legacy-ver-" + legacy_sched[:6],
        expectedEnabled=True,
        name="旧 tab 尝试覆盖",
        instruction="汇总本页",
        trigger="schedule",
        routine=True,
        pages=[page_a],
        interval=1440,
        next=stamp + 60_000,
        enabled=True,
        provider=prov_a,
        model="quill",
    )

    # 5. User inspects list, explicitly reviews and re-enables legacy_sched, then runs cleanly.
    listed = _ai(owner, "agents", prefix=prefix_a)
    reviewed = next(a for a in listed["agents"] if a["id"] == legacy_sched)
    assert reviewed["needsReview"] is True and reviewed["enabled"] is False
    assert any(j["status"] == "paused" for j in listed["jobs"])

    saved = _ai(
        owner,
        "agent-save",
        prefix=prefix_a,
        id=legacy_sched,
        expectedVersion=reviewed["version"],
        expectedNext=reviewed["next"],
        expectedEnabled=False,
        name="核对后的定时任务",
        instruction="汇总本页",
        trigger="schedule",
        routine=True,
        pages=[page_a],
        interval=1440,
        timeZone="Asia/Shanghai",
        next=now() + 3_600_000,
        enabled=True,
        provider=prov_a,
        model="quill",
    )
    updated_agent = next(a for a in saved["agents"] if a["id"] == legacy_sched)
    assert updated_agent["enabled"] is True and "needsReview" not in updated_agent

    # Even though 20 legacy jobs were paused inside the past hour, manual run after review succeeds!
    _ai(owner, "agent-run", prefix=prefix_a, id=legacy_sched)
    job = automation.pickup(site)
    assert job and job["workspace_id"] == wid_a and job["agent"] == legacy_sched
    asyncio.run(automation.work(site, job))
    assert len(site.mock.calls) >= 1

    # Result must live strictly inside child_a, never leaking to primary or child_b.
    after_a = _ai(owner, "agents", prefix=prefix_a)
    assert any(j["id"] == job["id"] and j["status"] == "done" for j in after_a["jobs"])
    assert _ai(owner, "agents")["jobs"] == []
    with site.db() as pdb:
        assert pdb.execute("SELECT COUNT(*) FROM chats").fetchone()[0] == 0
    with child_a.db() as cdb:
        assert cdb.execute("SELECT COUNT(*) FROM chats").fetchone()[0] == 1
    with child_b.db() as bdb:
        assert bdb.execute("SELECT COUNT(*) FROM chats").fetchone()[0] == 0


def test_legacy_quarantine_before_first_poll_does_not_clobber_newly_created_agent(tmp_path):
    """Manage/fire paths establish secondary baseline first so legacy backlog is isolated while new agents run."""
    site, _app, owner = _setup_app(tmp_path)
    wid, prefix, prov, page = _create_workspace(owner, "先访问旧副空间")
    owner_id = _team(owner, "sync", prefix=prefix)["user"]["id"]
    child = site.manager.resolve(wid)

    with child.db(True) as db:
        db.execute("DELETE FROM meta WHERE k=?", (automation.SECONDARY_READY_KEY,))
    legacy_id = _insert_legacy_agent_and_jobs(
        child,
        owner_id,
        page,
        prov,
        name="旧定时代理",
        trigger="schedule",
        enabled=True,
        next_ms=now() - 10_000,
        queued_jobs=1,
    )

    # Without calling pickup() first, user creates a brand-new agent via HTTP.
    new_resp = _ai(
        owner,
        "agent-save",
        prefix=prefix,
        name="升级后新建定时任务",
        instruction="只做摘要",
        trigger="schedule",
        routine=True,
        pages=[page],
        interval=1440,
        next=now() - 1_000,
        enabled=True,
        provider=prov,
        model="quill",
    )
    new_id = new_resp["id"]
    legacy_state = next(a for a in new_resp["agents"] if a["id"] == legacy_id)
    new_state = next(a for a in new_resp["agents"] if a["id"] == new_id)
    assert legacy_state["enabled"] is False and legacy_state["needsReview"] is True
    assert new_state["enabled"] is True and "needsReview" not in new_state

    # Now poll: only the newly created agent runs; legacy agent remains paused.
    picked = automation.pickup(site)
    assert picked and picked["workspace_id"] == wid and picked["agent"] == new_id
    assert automation.pickup(site) is None
    asyncio.run(automation.work(site, picked))
    assert len(site.mock.calls) >= 1

    # Also test fire() path on another untouched legacy workspace before any poll or manage call.
    wid2, prefix2, prov2, page2 = _create_workspace(owner, "先编辑旧副空间")
    child2 = site.manager.resolve(wid2)
    with child2.db(True) as db:
        db.execute("DELETE FROM meta WHERE k=?", (automation.SECONDARY_READY_KEY,))
    legacy_change2 = _insert_legacy_agent_and_jobs(
        child2,
        owner_id,
        page2,
        prov2,
        name="旧事件代理2",
        trigger="change",
        enabled=True,
        queued_jobs=0,
    )
    _commit_page(owner, prefix=prefix2, title="直接触发 fire")
    with child2.db() as db:
        cfg2 = load(db.execute("SELECT settings FROM agents WHERE id=?", (legacy_change2,)).fetchone()[0])
        assert cfg2["enabled"] is False and cfg2["needsReview"] is True
        assert db.execute("SELECT COUNT(*) FROM jobs WHERE status='queued'").fetchone()[0] == 0


def test_fair_round_robin_polling_and_dynamic_secondary_discovery(tmp_path):
    """Busy primary or secondary must not starve peers; newly created workspaces are picked up dynamically."""
    site, _app, owner = _setup_app(tmp_path)
    p_prov = _add_provider(owner)
    p_page = _team(owner, "sync")["doc"]["home"]
    wid_a, prefix_a, prov_a, page_a = _create_workspace(owner, "空间A")
    wid_b, prefix_b, prov_b, page_b = _create_workspace(owner, "空间B")

    def enqueue_n(prefix, prov, page, count):
        ids = []
        for i in range(count):
            aid = _ai(
                owner,
                "agent-save",
                prefix=prefix,
                name=f"任务-{prefix or 'primary'}-{i}",
                instruction="汇总",
                trigger="change",
                pages=[page],
                enabled=True,
                provider=prov,
                model="quill",
            )["id"]
            _ai(owner, "agent-run", prefix=prefix, id=aid)
            ids.append(aid)
        return ids

    enqueue_n("", p_prov, p_page, 4)
    enqueue_n(prefix_a, prov_a, page_a, 3)
    enqueue_n(prefix_b, prov_b, page_b, 2)

    order = []
    while (job := automation.pickup(site)) is not None:
        order.append(job["workspace_id"])
        target = site if not job["workspace_id"] else site.manager.resolve(job["workspace_id"])
        with target.db(True) as db:
            db.execute("UPDATE jobs SET status='done', done=? WHERE id=?", (now(), job["id"]))

    assert order == ["", wid_a, wid_b, "", wid_a, wid_b, "", wid_a, ""]

    # Dynamically create workspace C after polling has already run; verify immediate discovery + full work().
    wid_c, prefix_c, prov_c, page_c = _create_workspace(owner, "动态空间C")
    aid_c = _ai(
        owner,
        "agent-save",
        prefix=prefix_c,
        name="动态空间定时任务",
        instruction="输出动态空间总结",
        trigger="schedule",
        routine=True,
        pages=[page_c],
        interval=1440,
        next=now() - 1_000,
        enabled=True,
        provider=prov_c,
        model="quill",
    )["id"]
    job_c = automation.pickup(site)
    assert job_c and job_c["workspace_id"] == wid_c and job_c["agent"] == aid_c
    asyncio.run(automation.work(site, job_c))
    res_c = _ai(owner, "agents", prefix=prefix_c)
    assert any(j["id"] == job_c["id"] and j["status"] == "done" for j in res_c["jobs"])
    assert len(site.mock.calls) >= 1


def test_restart_anti_replay_running_queued_and_stale_schedules(tmp_path):
    """On process restart, running crashes fail, pre-restart queued jobs pause, and stale schedules fast-forward without billing."""
    clock = [1_770_000_000_000]  # fixed synthetic ms timestamp

    with patch.object(automation, "now", lambda: clock[0]):
        site1, _app1, owner1 = _setup_app(tmp_path)
        p_prov = _add_provider(owner1)
        p_page = _team(owner1, "sync")["doc"]["home"]
        wid, prefix, c_prov, c_page = _create_workspace(owner1, "重启测试空间")

        # Create agents in both primary and secondary.
        p_sched = _ai(
            owner1,
            "agent-save",
            name="主空间定时",
            instruction="汇总",
            trigger="schedule",
            routine=True,
            pages=[p_page],
            interval=60,
            next=clock[0] + 3_600_000,
            enabled=True,
            provider=p_prov,
            model="quill",
        )["id"]
        c_sched = _ai(
            owner1,
            "agent-save",
            prefix=prefix,
            name="副空间定时",
            instruction="汇总",
            trigger="schedule",
            routine=True,
            pages=[c_page],
            interval=60,
            next=clock[0] + 3_600_000,
            enabled=True,
            provider=c_prov,
            model="quill",
        )["id"]
        c_queued_agent = _ai(
            owner1,
            "agent-save",
            prefix=prefix,
            name="副空间待跑任务",
            instruction="汇总",
            trigger="change",
            pages=[c_page],
            enabled=True,
            provider=c_prov,
            model="quill",
        )["id"]
        c_running_agent = _ai(
            owner1,
            "agent-save",
            prefix=prefix,
            name="副空间崩溃任务",
            instruction="汇总",
            trigger="change",
            pages=[c_page],
            enabled=True,
            provider=c_prov,
            model="quill",
        )["id"]

        # Enqueue one queued job and one in-flight running job (+ running agent_run & ai_attempt) in secondary.
        _ai(owner1, "agent-run", prefix=prefix, id=c_queued_agent)
        _ai(owner1, "agent-run", prefix=prefix, id=c_running_agent)
        child1 = site1.manager.resolve(wid)
        owner_id = _team(owner1, "sync", prefix=prefix)["user"]["id"]
        with child1.db(True) as db:
            db.execute("UPDATE jobs SET status='running' WHERE agent=?", (c_running_agent,))
            db.execute(
                "INSERT INTO agent_runs(id,agent,runner,started,status) VALUES(?,?,?,?,'running')",
                (uid(), c_running_agent, owner_id, clock[0]),
            )
            db.execute(
                "INSERT INTO ai_attempts VALUES(?,?,?,?,?,'running','')",
                (uid(), owner_id, uid(), clock[0], "agent"),
            )

        # Simulate 3-hour downtime before new process starts: both schedules are now stale (overdue by 2 hours).
        clock[0] += 3 * 3_600_000

        # Process #2 boots on the same data directory (without loading child site via HTTP first!).
        site2 = Site(tmp_path / "team", origin=ORIGIN, lab=True)
        site2.mock = Fake()
        app_for(site2)

        async def run_queue_briefly():
            task = asyncio.create_task(automation.queue(site2))
            await asyncio.sleep(0.08)
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

        asyncio.run(run_queue_briefly())

        # ZERO model calls after restart!
        assert site2.mock.calls == []
        assert automation.pickup(site2) is None

        child2 = site2.manager.resolve(wid)
        with child2.db() as db:
            run_status = db.execute("SELECT status FROM jobs WHERE agent=?", (c_running_agent,)).fetchone()[0]
            queued_row = db.execute("SELECT status, info FROM jobs WHERE agent=?", (c_queued_agent,)).fetchone()
            assert run_status == "failed"
            assert queued_row["status"] == "paused"
            assert "重启" in queued_row["info"]
            assert db.execute("SELECT COUNT(*) FROM agent_runs WHERE status='running'").fetchone()[0] == 0
            assert db.execute("SELECT COUNT(*) FROM ai_attempts WHERE status='running'").fetchone()[0] == 0
            c_cfg = load(db.execute("SELECT settings FROM agents WHERE id=?", (c_sched,)).fetchone()[0])
            assert c_cfg["next"] > clock[0]
            assert c_cfg["lastScheduled"] == 1_770_000_000_000 + 3_600_000

        with site2.db() as pdb:
            p_cfg = load(pdb.execute("SELECT settings FROM agents WHERE id=?", (p_sched,)).fetchone()[0])
            assert p_cfg["next"] > clock[0]

        # Idempotent second restart must not create duplicate paused entries.
        with child2.db() as db:
            before_count = db.execute("SELECT COUNT(*) FROM jobs").fetchone()[0]
        rec = automation.recover(site2, clock[0])
        assert rec[wid] == {"interrupted": 0, "pausedQueued": 0, "skippedSchedules": 0}
        with child2.db() as db:
            assert db.execute("SELECT COUNT(*) FROM jobs").fetchone()[0] == before_count

        # Once the clock reaches the NEXT future slot, each schedule runs exactly once and never replays the same slot.
        next_due = c_cfg["next"]
        clock[0] = next_due
        j1 = automation.pickup(site2)
        j2 = automation.pickup(site2)
        assert j1 and j2
        assert {j1["workspace_id"], j2["workspace_id"]} == {"", wid}
        assert automation.pickup(site2) is None
        asyncio.run(automation.work(site2, j1))
        asyncio.run(automation.work(site2, j2))
        assert len(site2.mock.calls) >= 2

        # Even if next is artificially reset back to lastScheduled, same slot is NOT re-enqueued.
        with child2.db(True) as db:
            cfg_now = load(db.execute("SELECT settings FROM agents WHERE id=?", (c_sched,)).fetchone()[0])
            cfg_now["next"] = cfg_now["lastScheduled"]
            db.execute("UPDATE agents SET settings=? WHERE id=?", (dump(cfg_now), c_sched))
        assert automation.pickup(site2) is None


def test_deletion_and_revocation_safety_during_poll_and_execution(tmp_path, monkeypatch):
    """Workspace deletion (before/during work), member disable/demote/remove, page revocation, and broken DBs stay safe."""
    site, app, owner = _setup_app(tmp_path)

    # --- 1. Delete workspace between pickup() and work(), and during run_agent() ---
    wid_before, prefix_before, prov_before, page_before = _create_workspace(owner, "执行前删除")
    wid_mid, prefix_mid, prov_mid, page_mid = _create_workspace(owner, "执行中删除")
    wid_keep, prefix_keep, prov_keep, page_keep = _create_workspace(owner, "保留空间")

    a_before = _ai(
        owner,
        "agent-save",
        prefix=prefix_before,
        name="删前任务",
        instruction="汇总",
        trigger="change",
        pages=[page_before],
        enabled=True,
        provider=prov_before,
        model="quill",
    )["id"]
    a_mid = _ai(
        owner,
        "agent-save",
        prefix=prefix_mid,
        name="删中任务",
        instruction="汇总",
        trigger="change",
        pages=[page_mid],
        enabled=True,
        provider=prov_mid,
        model="quill",
    )["id"]
    a_keep = _ai(
        owner,
        "agent-save",
        prefix=prefix_keep,
        name="保留任务",
        instruction="汇总",
        trigger="change",
        pages=[page_keep],
        enabled=True,
        provider=prov_keep,
        model="quill",
    )["id"]

    _ai(owner, "agent-run", prefix=prefix_before, id=a_before)
    job_before = automation.pickup(site)
    assert job_before and job_before["workspace_id"] == wid_before
    # Delete workspace BEFORE work() starts.
    _team(owner, "workspace-delete", prefix=prefix_before, confirm="执行前删除")
    folder_before = site.root / "workspaces" / wid_before
    assert not folder_before.exists()
    asyncio.run(automation.work(site, job_before))
    assert site.mock.calls == []
    assert not folder_before.exists()

    # Delete workspace WHILE run_agent() is executing.
    _ai(owner, "agent-run", prefix=prefix_mid, id=a_mid)
    job_mid = automation.pickup(site)
    assert job_mid and job_mid["workspace_id"] == wid_mid
    folder_mid = site.root / "workspaces" / wid_mid

    orig_run_agent = automation.run_agent

    async def delete_mid_flight(gw, plan, *args, **kwargs):
        await asyncio.to_thread(_team, owner, "workspace-delete", prefix=prefix_mid, confirm="执行中删除")
        return "mid-flight-answer"

    monkeypatch.setattr(automation, "run_agent", delete_mid_flight)
    asyncio.run(automation.work(site, job_mid))
    monkeypatch.setattr(automation, "run_agent", orig_run_agent)
    assert not folder_mid.exists()
    with site.db() as pdb:
        assert pdb.execute("SELECT COUNT(*) FROM chats").fetchone()[0] == 0

    # Surviving workspace continues polling cleanly after deletions.
    _ai(owner, "agent-run", prefix=prefix_keep, id=a_keep)
    job_keep = automation.pickup(site)
    assert job_keep and job_keep["workspace_id"] == wid_keep
    asyncio.run(automation.work(site, job_keep))
    assert any(j["id"] == job_keep["id"] and j["status"] == "done" for j in _ai(owner, "agents", prefix=prefix_keep)["jobs"])

    # --- 2. Secondary workspace member disable, demote to guest, page revoke, ai-policy deny, and agent delete ---
    wid_sec, prefix_sec, _prov_sec, page_sec = _create_workspace(owner, "权限测试空间")
    inv_code = _team(owner, "invite", prefix=prefix_sec, kind="member", role=4)["code"]
    bob = _connect(app)
    _team(bob, "join", prefix=prefix_sec, username="bob", name="Bob", password=PW, invite=inv_code)
    bob_id = _team(bob, "sync", prefix=prefix_sec)["user"]["id"]
    _team(owner, "grant", prefix=prefix_sec, page=page_sec, target=bob_id, role=5)
    bob_prov = _add_provider(bob, prefix=prefix_sec)

    bob_agent = _ai(
        bob,
        "agent-save",
        prefix=prefix_sec,
        name="Bob 自动任务",
        instruction="汇总",
        trigger="change",
        pages=[page_sec],
        enabled=True,
        provider=bob_prov,
        model="quill",
    )["id"]

    # 2a. Revoke Bob's page role from FULL (5) down to EDIT (4) before execution -> zero model calls!
    calls_before = len(site.mock.calls)
    _ai(bob, "agent-run", prefix=prefix_sec, id=bob_agent)
    job_revoked = automation.pickup(site)
    assert job_revoked and job_revoked["workspace_id"] == wid_sec
    _team(owner, "grant", prefix=prefix_sec, page=page_sec, target=bob_id, role=4)
    asyncio.run(automation.work(site, job_revoked))
    assert len(site.mock.calls) == calls_before
    assert _ai(bob, "agents", prefix=prefix_sec)["jobs"][0]["status"] == "failed"

    # Restore FULL role, then test ai-policy deny=True before work -> zero model calls!
    _team(owner, "grant", prefix=prefix_sec, page=page_sec, target=bob_id, role=5)
    _ai(bob, "agent-run", prefix=prefix_sec, id=bob_agent)
    job_denied = automation.pickup(site)
    _team(owner, "ai-policy", prefix=prefix_sec, page=page_sec, deny=True)
    asyncio.run(automation.work(site, job_denied))
    assert len(site.mock.calls) == calls_before
    _team(owner, "ai-policy", prefix=prefix_sec, page=page_sec, deny=False)

    # 2b. Demote Bob to guest while job is queued -> pickup fails the queued job instead of running it!
    _ai(bob, "agent-run", prefix=prefix_sec, id=bob_agent)
    _team(owner, "role", prefix=prefix_sec, user=bob_id, kind="guest")
    assert automation.pickup(site) is None
    child_sec = site.manager.resolve(wid_sec)
    with child_sec.db() as db:
        assert db.execute("SELECT COUNT(*) FROM jobs WHERE status='queued'").fetchone()[0] == 0

    # 2c. Re-promote Bob, enqueue, then disable Bob -> pickup fails the queued job and skips schedule!
    _team(owner, "role", prefix=prefix_sec, user=bob_id, kind="member")
    _ai(bob, "agent-run", prefix=prefix_sec, id=bob_agent)
    _team(owner, "disable", prefix=prefix_sec, user=bob_id, disabled=True)
    assert automation.pickup(site) is None
    assert len(site.mock.calls) == calls_before

    # 2d. Deleted agent in queue must not block sibling owner agent in same workspace.
    owner_prov_sec = _add_provider(owner, prefix=prefix_sec)
    del_agent = _ai(
        owner,
        "agent-save",
        prefix=prefix_sec,
        name="将被删除的代理",
        instruction="汇总",
        trigger="change",
        pages=[page_sec],
        enabled=True,
        provider=owner_prov_sec,
        model="quill",
    )["id"]
    live_agent = _ai(
        owner,
        "agent-save",
        prefix=prefix_sec,
        name="正常代理",
        instruction="汇总",
        trigger="change",
        pages=[page_sec],
        enabled=True,
        provider=owner_prov_sec,
        model="quill",
    )["id"]
    _ai(owner, "agent-run", prefix=prefix_sec, id=del_agent)
    _ai(owner, "agent-delete", prefix=prefix_sec, id=del_agent)
    _ai(owner, "agent-run", prefix=prefix_sec, id=live_agent)
    picked_live = automation.pickup(site)
    assert picked_live and picked_live["agent"] == live_agent

    # 2e. Ownership change of agent between pickup and work -> zero model calls!
    owner_id_sec = _team(owner, "sync", prefix=prefix_sec)["user"]["id"]
    inv_carol = _team(owner, "invite", prefix=prefix_sec, kind="member", role=4)["code"]
    carol = _connect(app)
    _team(carol, "join", prefix=prefix_sec, username="carol", name="Carol", password=PW, invite=inv_carol)
    carol_id = _team(carol, "sync", prefix=prefix_sec)["user"]["id"]
    _team(owner, "grant", prefix=prefix_sec, page=page_sec, target=carol_id, role=5)
    own_change_agent = _ai(
        owner,
        "agent-save",
        prefix=prefix_sec,
        name="归属变更代理",
        instruction="汇总",
        trigger="change",
        pages=[page_sec],
        enabled=True,
        provider=owner_prov_sec,
        model="quill",
    )["id"]
    _ai(owner, "agent-run", prefix=prefix_sec, id=own_change_agent)
    job_own = automation.pickup(site)
    assert job_own and job_own["agent"] == own_change_agent
    calls_before_own = len(site.mock.calls)
    with child_sec.db(True) as db:
        db.execute("UPDATE agents SET user=? WHERE id=?", (carol_id, own_change_agent))
    asyncio.run(automation.work(site, job_own))
    assert len(site.mock.calls) == calls_before_own
    with child_sec.db() as db:
        assert db.execute("SELECT status FROM jobs WHERE id=?", (job_own["id"],)).fetchone()[0] == "failed"

    # 2f. Agent owner removed from secondary workspace (user row deleted) -> queued job fails safely without crashing.
    inv_dave = _team(owner, "invite", prefix=prefix_sec, kind="member", role=4)["code"]
    dave = _connect(app)
    _team(dave, "join", prefix=prefix_sec, username="dave", name="Dave", password=PW, invite=inv_dave)
    dave_id = _team(dave, "sync", prefix=prefix_sec)["user"]["id"]
    _team(owner, "grant", prefix=prefix_sec, page=page_sec, target=dave_id, role=5)
    dave_prov = _add_provider(dave, prefix=prefix_sec)
    dave_agent = _ai(
        dave,
        "agent-save",
        prefix=prefix_sec,
        name="被移出成员代理",
        instruction="汇总",
        trigger="change",
        pages=[page_sec],
        enabled=True,
        provider=dave_prov,
        model="quill",
    )["id"]
    _ai(dave, "agent-run", prefix=prefix_sec, id=dave_agent)
    with child_sec.db(True) as db:
        db.execute("DELETE FROM users WHERE id=?", (dave_id,))
    assert automation.pickup(site) is None
    with child_sec.db() as db:
        assert db.execute("SELECT status FROM jobs WHERE agent=?", (dave_agent,)).fetchone()[0] == "failed"

    # --- 3. Corrupted secondary workspace folder/DB must be safely skipped without breaking other workspaces ---
    wid_bad, _prefix_bad, _prov_bad, _page_bad = _create_workspace(owner, "损坏空间")
    bad_child = site.manager.resolve(wid_bad)
    # Remove its sqlite file while keeping row in primary workspaces table to simulate corruption/archive.
    bad_child.path.unlink()
    assert not site.manager.is_active(bad_child)
    assert wid_bad not in [s.workspace_id for s in site.manager.all_sites()]
    # Primary & healthy secondaries still poll without raising.
    assert automation.pickup(site) is None


def test_request_id_idempotency_all_triggers_and_legacy_receipt_compat(tmp_path):
    """requestId deduplication + 409 conflict checks work uniformly for change, manual, schedule, etc."""
    site, app, owner = _setup_app(tmp_path)
    prov = _add_provider(owner)
    page = _team(owner, "sync")["doc"]["home"]
    wid, prefix, c_prov, c_page = _create_workspace(owner, "幂等测试副空间")

    # Add a second member in primary to verify per-user scoping of requestId.
    inv = _team(owner, "invite", kind="member", role=4)["code"]
    peer = _connect(app)
    _team(peer, "join", username="peer", name="Peer", password=PW, invite=inv)
    peer_id = _team(peer, "sync")["user"]["id"]
    _team(owner, "grant", page=page, target=peer_id, role=5)
    peer_prov = _add_provider(peer)

    # 1. trigger="change" idempotency: serial retry, pause preservation, 409 conflict on change, 409 after delete.
    change_payload = dict(
        requestId="reqChange01",
        name="变更监控",
        instruction="检测变更",
        trigger="change",
        pages=[page],
        enabled=True,
        provider=prov,
        model="quill",
    )
    first = _ai(owner, "agent-save", **change_payload)
    second = _ai(owner, "agent-save", **change_payload)
    assert first["id"] == second["id"]
    assert sum(1 for a in second["agents"] if a["id"] == first["id"]) == 1

    # Different user with same requestId succeeds independently and gets a distinct id.
    peer_first = _ai(peer, "agent-save", **{**change_payload, "provider": peer_prov})
    assert peer_first["id"] != first["id"]

    # Pause the agent, then replay original requestId -> returns same id AND does NOT re-enable!
    _ai(owner, "agent-pause", id=first["id"])
    replay_after_pause = _ai(owner, "agent-save", **change_payload)
    assert replay_after_pause["id"] == first["id"]
    paused_entry = next(a for a in replay_after_pause["agents"] if a["id"] == first["id"])
    assert paused_entry["enabled"] is False

    # Same requestId with mutated params (different name OR different trigger) -> 409 conflict!
    _ai(owner, "agent-save", status=409, **{**change_payload, "name": "改名冲突"})
    _ai(owner, "agent-save", status=409, **{**change_payload, "trigger": "manual", "enabled": False})

    # Delete agent then replay same requestId -> 409 conflict!
    _ai(owner, "agent-delete", id=first["id"])
    _ai(owner, "agent-save", status=409, **change_payload)

    # 2. trigger="manual" and omitted trigger (defaults to manual) idempotency + conflict.
    manual_payload = dict(
        requestId="reqManual01",
        name="手动助手",
        instruction="按需总结",
        trigger="manual",
    )
    m1 = _ai(owner, "agent-save", **manual_payload)
    m2 = _ai(owner, "agent-save", **manual_payload)
    assert m1["id"] == m2["id"]
    _ai(owner, "agent-save", status=409, **{**manual_payload, "instruction": "改了指令"})

    # 3. Other triggers: comment, mention, meeting, schedule.
    for trig in ("comment", "mention", "meeting", "schedule"):
        req_id = f"req_{trig}_01"
        body = dict(
            requestId=req_id,
            name=f"触发器-{trig}",
            instruction="总结",
            trigger=trig,
            pages=[page],
            enabled=True,
            provider=prov,
            model="quill",
            next=now() + 3_600_000,
        )
        r1 = _ai(owner, "agent-save", **body)
        r2 = _ai(owner, "agent-save", **body)
        assert r1["id"] == r2["id"]
        _ai(owner, "agent-save", status=409, **{**body, "name": "冲突名"})

    # 4. Invalid requestId rejected with 422.
    for bad in ("", "bad space", "../evil", "x" * 121):
        _ai(owner, "agent-save", status=422, requestId=bad, name="无效", instruction="测试", trigger="manual")

    # 5. Secondary workspace concurrent retry for trigger="change" (real multi-thread SQLite contention).
    child_site = site.manager.resolve(wid)
    sec_owner_uid = _team(owner, "sync", prefix=prefix)["user"]["id"]
    sec_payload = dict(
        action="agent-save",
        requestId="secChangeConcurrent",
        name="副空间并发幂等",
        instruction="副空间总结",
        trigger="change",
        pages=[c_page],
        enabled=True,
        provider=c_prov,
        model="quill",
    )

    def save_in_secondary(_):
        with child_site.db(True) as db:
            actor = account(db, sec_owner_uid)
            return automation.manage(child_site, Scope(db, actor), "agent-save", dict(sec_payload))["id"]

    with ThreadPoolExecutor(max_workers=4) as pool:
        sec_ids = list(pool.map(save_in_secondary, range(4)))
    assert len(set(sec_ids)) == 1
    _ai(
        owner,
        "agent-save",
        status=409,
        prefix=prefix,
        **({k: v for k, v in sec_payload.items() if k != "action"} | {"name": "副空间冲突"}),
    )

    # 6. Backward compatibility with pre-existing legacy 'schedule:<id>' receipt rows.
    legacy_req_id = "legacySchedReceipt"
    legacy_body = dict(
        requestId=legacy_req_id,
        name="旧收据定时任务",
        instruction="兼容测试",
        trigger="schedule",
        pages=[page],
        enabled=True,
        provider=prov,
        model="quill",
        next=now() + 7_200_000,
    )
    created = _ai(owner, "agent-save", **legacy_body)
    owner_uid = _team(owner, "sync")["user"]["id"]
    with site.db(True) as db:
        # Rewrite receipt key to legacy 'schedule:' prefix to simulate pre-upgrade DB state.
        db.execute(
            "UPDATE receipts SET request=? WHERE uid=? AND request=?",
            ("schedule:" + legacy_req_id, owner_uid, "agent-save:" + legacy_req_id),
        )
    replayed = _ai(owner, "agent-save", **legacy_body)
    assert replayed["id"] == created["id"]
    _ai(owner, "agent-save", status=409, **{**legacy_body, "trigger": "change"})
