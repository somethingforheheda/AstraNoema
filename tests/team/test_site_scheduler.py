"""Synthetic team worker probes. Use pytest -s to see the timing and connection counts."""

import json
import os
import sqlite3
import statistics
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing

from team import automation
from team.chat_trace import RETENTION
from native import Site
from team.core import dump
from native import app_for
from team.worker import worker_app

CLOCK = 1_900_000_000_000
ORIGIN = "http://testserver"


def worker(root):
    site = Site(root, origin=ORIGIN, lab=True, create=False)
    worker_app(site, root / "unused.sock")
    return site


def setup(tmp_path, count):
    primary = Site(tmp_path / "site", origin=ORIGIN, lab=True)
    app_for(primary)
    with primary.db(True) as db:
        db.execute("INSERT INTO users(id,username,name,kind) VALUES('admin','admin','Admin','owner')")
        for i in range(count):
            user, wid = f"user{i:04}", f"w{i:04}"
            db.execute(
                "INSERT INTO site_accounts(user_id,username,name,salt,verifier,scheme,home_workspace,created) "
                "VALUES(?,?,?,randomblob(16),randomblob(32),'test',?,?)",
                (user, user, user, wid, CLOCK + i),
            )
            folder = primary.root / "workspaces" / wid
            folder.mkdir(parents=True)
            # Clone the empty, Rust-initialized schema for this large synthetic fixture.
            with sqlite3.connect(folder / "team.sqlite3") as child:
                with sqlite3.connect(primary.path) as template:
                    template.backup(child)
                child.execute("INSERT INTO users(id,username,name,kind) VALUES(?,?,?,'owner')", (user,user,user))
                child.execute("INSERT INTO meta VALUES(?,?)", (automation.SECONDARY_READY_KEY, str(CLOCK)))
                from notebook_api import make_page
                page = make_page("Synthetic")
                child.execute("INSERT INTO pages(id,owner,sort,rev,data) VALUES(?,?,1,1,?)",
                              (page["id"], user, dump(page)))
            (folder / "files").mkdir()
            with sqlite3.connect(folder / "files/notebook.sqlite3") as index:
                with sqlite3.connect(primary.attachments.path) as template:
                    template.backup(index)
            db.execute("INSERT INTO workspaces(id,name,owner,created) VALUES(?,?,?,?)", (wid,"Synthetic",user,CLOCK+i))
    return primary.root


def db_path(root, i):
    return root / "workspaces" / f"w{i:04}" / "team.sqlite3"


def add_schedule(root, i, due, enabled=True):
    with closing(sqlite3.connect(db_path(root, i))) as db, db:
        page = db.execute("SELECT id FROM pages LIMIT 1").fetchone()[0]
        cfg = {
            "trigger": "schedule",
            "interval": 1440,
            "enabled": enabled,
            "next": due,
            "pages": [page],
            "dbs": [],
        }
        db.execute("INSERT INTO agents VALUES('task',?,'Task',?,?)", (f"user{i:04}", dump(cfg), CLOCK - 10))


def test_cold_worker_polling_is_lazy_with_160_personal_workspaces(tmp_path, monkeypatch):
    root = setup(tmp_path, 160)
    clock = CLOCK
    monkeypatch.setattr(automation, "now", lambda: clock)
    original = sqlite3.connect
    opens = 0

    def counted(*args, **kw):
        nonlocal opens
        opens += 1
        return original(*args, **kw)

    monkeypatch.setattr(sqlite3, "connect", counted)
    snapshots = []
    for previous, count in [(0, 0), (0, 1), (1, 160)]:
        for i in range(previous, count):
            add_schedule(root, i, CLOCK + (10_000 if i == 0 else 600_000))
        site = worker(root)
        start = time.perf_counter()
        recovered = automation.recover(site, CLOCK)
        boot_ms = round((time.perf_counter() - start) * 1000, 2)
        assert len(recovered) == 161 and not any(any(r.values()) for r in recovered.values())
        assert automation.pickup(site) is None
        times = []
        for _ in range(3):
            opens = 0
            start = time.perf_counter()
            assert automation.pickup(site) is None
            times.append((time.perf_counter() - start) * 1000)
        row = {
            "plans": count,
            "boot_ms": boot_ms,
            "median_ms": round(statistics.median(times), 2),
            "cached": len(site.manager.sites),
            "opens": opens,
        }
        if os.path.isdir("/dev/fd"):
            row["fds"] = len(os.listdir("/dev/fd")) - 1
        print(json.dumps(row))
        snapshots.append(row)
    clock += 10_001
    job = automation.pickup(site)
    assert job and (job["workspace_id"], job["user"]) == ("w0000", "user0000")
    assert automation.pickup(site) is None
    # Use structural bounds for CI. Timing is reported, never used as a pass threshold.
    assert all(row["cached"] == 0 and row["opens"] <= 165 for row in snapshots)
    assert set(site.manager.sites) == {"w0000"}


def test_external_enable_pause_and_uncommitted_updates_are_seen_in_order(tmp_path, monkeypatch):
    root = setup(tmp_path, 1)
    site = worker(root)
    clock = CLOCK
    monkeypatch.setattr(automation, "now", lambda: clock)
    automation.recover(site, CLOCK)
    assert automation.pickup(site) is None
    add_schedule(root, 0, CLOCK + 1)

    def external(enabled):
        subprocess.run(
            [
                sys.executable,
                "-IB",
                "-c",
                (
                    "import sqlite3,sys;db=sqlite3.connect(sys.argv[1]);"
                    "db.execute(\"UPDATE agents SET settings=json_set(settings,'$.enabled',?)\",(int(sys.argv[2]),));"
                    "db.commit();db.close()"
                ),
                str(db_path(root, 0)),
                str(int(enabled)),
            ],
            check=True,
            timeout=15,
        )

    external(False)
    clock += 2
    assert automation.pickup(site) is None
    with closing(sqlite3.connect(db_path(root, 0))) as writer, ThreadPoolExecutor(max_workers=1) as pool:
        writer.execute("BEGIN IMMEDIATE")
        writer.execute("UPDATE agents SET settings=json_set(settings,'$.enabled',1)")
        # WAL readers can see the committed disabled state without waiting for this writer.
        try:
            assert pool.submit(automation.pickup, site).result(timeout=2) is None
        finally:
            writer.rollback()
        external(True)
        job = automation.pickup(site)
        assert job and (job["workspace_id"], job["agent"]) == ("w0000", "task")
        assert automation.pickup(site) is None


def test_legacy_schedule_recovery_and_diagnostics_remain_isolated(tmp_path, monkeypatch):
    root = setup(tmp_path, 4)
    site = worker(root)
    monkeypatch.setattr(automation, "now", lambda: CLOCK)
    add_schedule(root, 0, CLOCK - 1000)
    add_schedule(root, 1, CLOCK - 1000)
    with closing(sqlite3.connect(db_path(root, 0))) as db, db:
        db.execute("DELETE FROM meta WHERE k=?", (automation.SECONDARY_READY_KEY,))
        db.execute("INSERT INTO jobs VALUES('old','task',?,'queued','',NULL)", (CLOCK - 10,))
    with closing(sqlite3.connect(db_path(root, 2))) as db, db:
        db.execute(
            "INSERT INTO ai_attempts VALUES('stale','user0002','chat',?,'chat','done','{}')",
            (CLOCK - RETENTION - 1,),
        )
        db.execute(
            "INSERT INTO agent_runs(id,agent,runner,status,started) VALUES('run','task','user0002','running',?)",
            (CLOCK - 1,),
        )
    result = automation.recover(site, CLOCK)
    assert result["w0001"]["skippedSchedules"] == 1
    assert automation.pickup(site) is None
    with closing(sqlite3.connect(db_path(root, 0))) as db:
        assert db.execute("SELECT status FROM jobs WHERE id='old'").fetchone()[0] == "paused"
        assert json.loads(db.execute("SELECT settings FROM agents").fetchone()[0])["needsReview"]
    with closing(sqlite3.connect(db_path(root, 2))) as db:
        assert db.execute("SELECT COUNT(*) FROM ai_attempts").fetchone()[0] == 0
        assert db.execute("SELECT status FROM agent_runs").fetchone()[0] == "interrupted"
    assert "w0003" not in site.manager.sites


def test_failed_boot_read_retries_with_original_cutoff(tmp_path, monkeypatch):
    """A temporarily busy store must not run pre-start jobs when it becomes readable."""
    root = setup(tmp_path, 1)
    site = worker(root)
    path = db_path(root, 0)
    add_schedule(root, 0, CLOCK + 60_000)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("INSERT INTO jobs VALUES('stale','task',?,'queued','',NULL)", (CLOCK - 1,))
    original = sqlite3.connect

    def locked(location, *args, **kwargs):
        if str(location).startswith(path.as_uri() + "?"):
            raise sqlite3.OperationalError("synthetic startup lock")
        return original(location, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(sqlite3, "connect", locked)
        assert "w0000" not in automation.recover(site, CLOCK)
    with closing(sqlite3.connect(path)) as db, db:
        for key, state in (("new", "queued"), ("live", "running")):
            db.execute(
                "INSERT INTO agents SELECT ?,user,name,settings,updated FROM agents WHERE id='task'", (key,)
            )
            db.execute("INSERT INTO jobs VALUES(?,?,?,?,'',NULL)", (key, key, CLOCK + 1, state))
    monkeypatch.setattr(automation, "now", lambda: CLOCK + 3)
    job = automation.pickup(site)
    assert job and job["id"] == "new"
    with closing(sqlite3.connect(path)) as db:
        assert dict(db.execute("SELECT id,status FROM jobs")) == {
            "stale": "paused",
            "new": "running",
            "live": "running",
        }
    assert automation.pickup(site) is None
