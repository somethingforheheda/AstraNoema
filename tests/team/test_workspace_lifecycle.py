"""Synthetic process interleavings around a secondary workspace's removal."""

import asyncio
import contextlib
import sqlite3

import pytest

from team import automation
from native import Site
from team.core import Site as WorkerSite
from team.core import Problem
from native import app_for
from team.worker import worker_app
from test_workspace_usage import ORIGIN, _env, _post, _prov, _save


def test_rejected_delete_keeps_live_workspace_and_subscribers(server):
    from conftest import connect, post
    from test_site_accounts import policy, signup

    app, admin, primary = server
    policy(admin, "open")
    with connect(app) as client:
        home = signup(client, "retained.owner")
        wid = home.split("/")[-1]
        workspace = post(client, "me", path=home)["workspace"]
        current = primary.manager.resolve(wid)
        post(client, "workspace-delete", 409, home, confirm=workspace["name"])
        assert primary.manager.is_active(current)
        assert primary.manager.resolve(wid).live is current.live
        assert post(client, "me", path=home)["workspace"] == workspace


def test_cold_open_during_workspace_deletion_never_creates_storage(tmp_path, monkeypatch):
    from team import workspaces

    site, _, owner, wid, prefix, _, _ = _env(tmp_path)
    worker = Site(site.root, origin=ORIGIN, lab=True)
    worker_app(worker, tmp_path / "live.sock", mock=True)
    folder = site.root / "workspaces" / wid
    opens = []

    def delete_before_open(path, **options):
        assert path == folder
        _post(owner, "/api/team", "workspace-delete", prefix=prefix, confirm="副空间")
        assert not folder.exists()
        opens.append(path)
        return WorkerSite(path, **options)

    monkeypatch.setattr(workspaces, "Site", delete_before_open)
    with pytest.raises(Problem) as denied:
        worker.manager.resolve(wid)
    assert denied.value.status == 404 and opens == [folder]
    assert not folder.exists() and wid not in worker.manager.sites


@pytest.mark.parametrize("event", ["sync", "read", "schedule"])
def test_worker_evicts_removed_secondary_without_touching_other_workspaces(tmp_path, event):
    site, _, owner, wid, prefix, _, _ = _env(tmp_path)
    kept_id = _post(owner, "/api/team", "workspace-create", name="保留")["id"]
    worker = Site(site.root, origin=ORIGIN, lab=True)
    worker_app(worker, tmp_path / "live.sock", mock=True)
    removed = worker.manager.resolve(wid)
    kept = worker.manager.resolve(kept_id)
    _post(owner, "/api/team", "workspace-delete", prefix=prefix, confirm="副空间")
    if event == "sync":
        with pytest.raises(Problem) as denied:
            worker.manager.resolve(wid)
        assert denied.value.status == 404
    elif event == "read":
        assert not worker.manager.is_active(removed)
    else:
        assert worker.manager.workspace_ids() == [kept_id]
    assert wid not in worker.manager.sites and getattr(removed, "_deleted", False)
    assert worker.manager.loaded() == [kept] and worker.manager.resolve(kept_id) is kept
    assert not removed.root.exists()
    with pytest.raises(Problem) as denied:
        with removed.db(True):
            pytest.fail("stale workspace accepted a writer")
    assert denied.value.status == 404 and not removed.root.exists()
    # A newly registered secondary without a vault can still set up its first provider.
    assert not kept.keyfile.exists()
    assert _prov(owner, f"/w/{kept_id}")
    assert kept.keyfile.is_file()


@pytest.mark.parametrize("kind", ["team", "media"])
def test_retained_handle_cannot_recreate_a_removed_database(tmp_path, kind):
    site, _, _, wid, _, _, _ = _env(tmp_path)
    child = site.manager.resolve(wid)
    path = child.path if kind == "team" else child.attachments.path
    path.unlink()
    if kind == "team":
        with pytest.raises(Problem) as denied:
            with child.db(True):
                pytest.fail("the deleted database was opened")
        assert denied.value.status == 404
    else:
        with pytest.raises((OSError, sqlite3.OperationalError, Problem)):
            child.attachments.check()
    assert not path.exists()


def test_existing_workspace_rejects_replaced_database_and_does_not_create_a_key(tmp_path):
    site, _, owner, *_ = _env(tmp_path)
    wid = _post(owner, "/api/team", "workspace-create", name="新工作区")["id"]
    child = site.manager.resolve(wid)
    assert not child.keyfile.exists()
    previous = child.path.with_suffix(".old")
    child.path.rename(previous)
    child.path.write_bytes(previous.read_bytes())
    assert child.path.stat().st_ino != previous.stat().st_ino
    with pytest.raises(Problem) as denied:
        with child.db(True):
            pytest.fail("stale handle followed a new database")
    assert denied.value.status == 404
    with pytest.raises(Problem):
        child.seal("demo-only")
    assert not child.keyfile.exists()


def test_removed_registration_invalidates_open_writer_and_first_key(tmp_path):
    site, _, owner, *_ = _env(tmp_path)
    wid = _post(owner, "/api/team", "workspace-create", name="临时空间")["id"]
    child = site.manager.resolve(wid)
    with pytest.raises(Problem) as denied:
        with child.db(True) as db:
            db.execute("INSERT INTO meta VALUES('pending-test','discard')")
            with site.db(True) as registry:
                assert registry.execute("DELETE FROM workspaces WHERE id=?", (wid,)).rowcount == 1
    assert denied.value.status == 404 and wid not in site.manager.sites
    with contextlib.closing(sqlite3.connect(child.path.as_uri() + "?mode=ro", uri=True)) as db:
        assert not db.execute("SELECT 1 FROM meta WHERE k='pending-test'").fetchone()
    with pytest.raises(Problem) as denied:
        child.seal("demo-only")
    assert denied.value.status == 404 and not child.keyfile.exists()


def test_existing_workspace_migrates_known_older_schema_without_creating_new_files(tmp_path):
    site, _, _, wid, *_ = _env(tmp_path)
    child = site.manager.resolve(wid)
    with child.db(True) as db:
        db.execute("DROP TABLE agent_runs")
    from native import clean
    from conftest import connect, post, PW

    clean()
    other = Site(site.root, origin=ORIGIN, lab=True)
    with connect(app_for(other)) as owner:
        post(owner, "login", username="owner", password=PW)
        post(owner, "sync", path=f"/w/{wid}")
    with other.manager.resolve(wid).db() as db:
        assert not db.execute("SELECT 1 FROM agent_runs").fetchone()


@pytest.mark.parametrize("kind", ["team", "media"])
def test_remove_between_file_check_and_sqlite_open(tmp_path, monkeypatch, kind):
    site, _, _, wid, *_ = _env(tmp_path)
    child = site.manager.resolve(wid)
    path = child.path if kind == "team" else child.attachments.path
    connect = sqlite3.connect

    def remove_then_connect(database, *args, **kwargs):
        path.unlink()
        monkeypatch.setattr(sqlite3, "connect", connect)
        return connect(database, *args, **kwargs)

    monkeypatch.setattr(sqlite3, "connect", remove_then_connect)
    if kind == "media":
        with pytest.raises((sqlite3.OperationalError, OSError)):
            with child.attachments.connect():
                pytest.fail("deleted attachment index opened")
    else:
        with pytest.raises(Problem) as denied:
            with child.db(True):
                pytest.fail("deleted workspace opened")
        assert denied.value.status == 404
    assert not path.exists()


def test_cold_open_rechecks_registration_after_open(tmp_path, monkeypatch):
    from team import workspaces

    site, _, _, wid, *_ = _env(tmp_path)
    worker = Site(site.root, origin=ORIGIN, lab=True)
    worker_app(worker, tmp_path / "live.sock", mock=True)

    def detach_after_open(*args, **options):
        child = WorkerSite(*args, **options)
        with site.db(True) as db:
            assert db.execute("DELETE FROM workspaces WHERE id=?", (wid,)).rowcount == 1
        return child

    monkeypatch.setattr(workspaces, "Site", detach_after_open)
    with pytest.raises(Problem) as denied:
        worker.manager.resolve(wid)
    assert denied.value.status == 404 and wid not in worker.manager.sites


@pytest.mark.parametrize("phase", ["commit", "failure-report"])
def test_workspace_detach_before_final_stream_packet(tmp_path, monkeypatch, phase):
    from team import ai

    site, _, owner, wid, prefix, _, page = _env(tmp_path)
    child = site.test_worker.manager.resolve(wid)
    start = child.db
    removed = []

    def detach():
        with site.db(True) as db:
            removed.append(db.execute("DELETE FROM workspaces WHERE id=?", (wid,)).rowcount)

    @contextlib.contextmanager
    def around_commit(write=False):
        with start(write) as db:
            yield db
            saved = write and db.execute("SELECT 1 FROM chats").fetchone()
        if saved and not removed:
            detach()

    def fail_reply(*args, **kwargs):
        @contextlib.contextmanager
        def gone_before_reporting(write=False):
            detach()
            with start(write) as db:
                yield db

        monkeypatch.setattr(child, "db", gone_before_reporting)
        raise Problem("对话已关闭或执行已结束", 409)

    if phase == "commit":
        monkeypatch.setattr(child, "db", around_commit)
    else:
        monkeypatch.setattr(ai, "store_chat", fail_reply)
    packets = _post(owner, "/api/ai", "generate", prefix=prefix, mode="chat",
                    prompt="总结", pages=[page], remember=True)
    assert removed == [1] and not any("finished" in p for p in packets)
    expected = "工作空间不存在" if phase == "commit" else "对话已关闭或执行已结束"
    assert packets[-1].get("error") == expected


def test_scheduler_skips_failure_report_for_a_removed_workspace(tmp_path, monkeypatch):
    site, _, owner, wid, prefix, provider, page = _env(tmp_path)
    aid = _save(owner, prefix, page, provider)["id"]
    _post(owner, "/api/ai", "agent-run", prefix=prefix, id=aid)
    job = automation.pickup(site)
    assert job and job["agent"] == aid
    child = site.manager.resolve(wid)
    start = child.db

    @contextlib.contextmanager
    def detach_on_report(write=False):
        with site.db(True) as registry:
            assert registry.execute("DELETE FROM workspaces WHERE id=?", (wid,)).rowcount == 1
        with start(write) as db:
            yield db

    async def fail(*args, **kwargs):
        monkeypatch.setattr(child, "db", detach_on_report)
        raise Problem("任务已停止", 409)

    monkeypatch.setattr(automation, "run_agent", fail)
    asyncio.run(automation.work(site, job))
    assert child._deleted and wid not in site.manager.sites
    assert _post(owner, "/api/team", "sync")["doc"]["home"]


def test_reopen_existing_store_with_uri_delimiters(tmp_path):
    root = tmp_path / "合成测试 #1 %3Fv=2 & 50%"
    site = Site(root, origin=ORIGIN, lab=True)
    reopened = Site(root, origin=ORIGIN, lab=True, create=False)
    assert site.attachments.current() and reopened.attachments.current()
    with reopened.db() as db:
        assert db.execute("SELECT v FROM meta WHERE k='access'").fetchone()[0] == "1"
    assert sorted(tmp_path.iterdir()) == [root]
