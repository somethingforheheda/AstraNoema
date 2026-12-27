"""Secondary backlog fire, worker receipts guard, slot-wait/mid-flight races, and billing isolation."""

from __future__ import annotations

import asyncio
import contextlib
import json
import sqlite3

import pytest
import starlette.testclient as stc

from lab.fake_provider import Fake
from team import automation
from team.core import Problem, Site, load, now
from team.http import app_for
from team.worker import worker_app

ORIGIN, PW = "http://testserver", "sample-only-local"


def _cli(app, **kw):
    return stc.TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN, "X-Boundless": "1"}, **kw)


def _post(c, ep, action, status=200, prefix="", **body):
    r = c.post(prefix + ep, json={"action": action, **body})
    assert r.status_code == status, (r.status_code, ep, action, r.text[:300])
    return (
        [json.loads(x) for x in r.text.splitlines()]
        if "ndjson" in r.headers.get("content-type", "")
        else r.json()
    )


def _prov(c, pfx="", secret="demo-writing"):
    return _post(
        c,
        "/api/ai",
        "provider",
        prefix=pfx,
        name="fake",
        base="https://provider.example/v1",
        secret=secret,
        models=["quill"],
        defaults={"chat": {"model": "quill"}, "agent": {"model": "quill"}},
    )["providers"][0]["id"]


def _commit_home(c, pfx="", title="更新页"):
    st = _post(c, "/api/team", "sync", prefix=pfx)
    pid = st["doc"]["home"]
    return _post(
        c,
        "/api/team",
        "commit",
        prefix=pfx,
        since=st["rev"],
        access=st["access"],
        versions=st["versions"],
        delta={"pages": {pid: dict(st["doc"]["pages"][pid], title=title)}},
    )


def _save(c, pfx, page, prov, name="任务", trigger="change", **kw):
    body = {"name": name, "instruction": "汇总", "trigger": trigger, **kw}
    return _post(
        c,
        "/api/ai",
        "agent-save",
        prefix=pfx,
        **(
            body
            if trigger == "manual"
            else {"pages": [page], "enabled": True, "provider": prov, "model": "quill", **body}
        ),
    )


def _env(tmp_path):
    site = Site(tmp_path / "team", origin=ORIGIN, lab=True)
    site.mock = Fake()
    app = app_for(site)
    owner = _cli(app)
    _post(owner, "/api/team", "setup", username="owner", name="Owner", password=PW)
    wid = _post(owner, "/api/team", "workspace-create", name="副空间")["id"]
    pfx = f"/w/{wid}"
    return (
        site,
        app,
        owner,
        wid,
        pfx,
        _prov(owner, pfx),
        _post(owner, "/api/team", "sync", prefix=pfx)["doc"]["home"],
    )


def _join_bob(app, owner, pfx, page, role=4):
    bob = _cli(app)
    _post(
        bob,
        "/api/team",
        "join",
        prefix=pfx,
        username="bob",
        name="Bob",
        password=PW,
        invite=_post(owner, "/api/team", "invite", prefix=pfx, kind="member", role=4)["code"],
    )
    bid = _post(bob, "/api/team", "sync", prefix=pfx)["user"]["id"]
    _post(owner, "/api/team", "grant", prefix=pfx, page=page, target=bid, role=role)
    return bob, bid, _prov(bob, pfx, secret="demo-research")


def test_legacy_secondary_commit_quarantine_and_post_quarantine_fire(tmp_path):
    site, _app, owner, wid, pfx, prov, page = _env(tmp_path)
    sdb, aid, t = (
        site.root / "workspaces" / wid / "team.sqlite3",
        _save(owner, pfx, page, prov, "旧变更")["id"],
        now(),
    )
    with sqlite3.connect(sdb) as db:
        db.execute("DELETE FROM meta WHERE k=?", (automation.SECONDARY_READY_KEY,))
        db.execute("INSERT INTO jobs VALUES('leg_q',?,?,'queued','',NULL)", (aid, t - 2000))
        db.commit()
    _commit_home(owner, pfx, "触发旧副空间隔离")
    with sqlite3.connect(sdb) as db:
        assert db.execute(
            "SELECT v FROM meta WHERE k=?", (automation.SECONDARY_READY_KEY,)
        ).fetchone() and {r[0] for r in db.execute("SELECT status FROM jobs WHERE agent=?", (aid,))} == {
            "paused"
        }
        cfg = load(db.execute("SELECT settings FROM agents WHERE id=?", (aid,)).fetchone()[0])
        assert cfg["enabled"] is False and cfg["needsReview"] is True
        db.executemany(
            "INSERT INTO jobs VALUES(?,?,?,'paused','legacy',?)",
            [(f"p_{i}", aid, t - 1000 + i, t) for i in range(20)],
        )
        db.commit()
    _save(
        owner,
        pfx,
        page,
        prov,
        "复核后变更",
        id=aid,
        expectedVersion=cfg["version"],
        expectedEnabled=False,
    )
    _commit_home(owner, pfx, "复核后编辑应入队")
    with sqlite3.connect(sdb) as db:
        assert (
            db.execute(
                "SELECT COUNT(*) FROM jobs WHERE agent=? AND status!='paused'", (aid,)
            ).fetchone()[0]
            == 1
        )


def test_worker_receipts_authorizer_guard_and_bg_work(tmp_path, monkeypatch):
    site, _app, owner, wid, pfx, prov, page = _env(tmp_path)
    p_home, p_prov, sdb, native = (
        _post(owner, "/api/team", "sync")["doc"]["home"],
        _prov(owner),
        site.root / "workspaces" / wid / "team.sqlite3",
        stc.TestClient.__name__ == "Native",
    )
    wsite = None if native else Site(site.root, origin=ORIGIN, lab=True)
    ai_cli = (
        owner
        if native
        else _cli(worker_app(wsite, tmp_path / "live.sock", mock=True), cookies=owner.cookies)
    )
    uid_owner = _post(owner, "/api/team", "sync", prefix=pfx)["user"]["id"]
    with sqlite3.connect(sdb) as db:
        db.execute(
            "INSERT INTO receipts VALUES(?,'tool:keep','f','{}'),(?,'ai:keep','f','{}'),(?,'edKeep','f','{}')",
            (uid_owner, uid_owner, uid_owner),
        )
        db.executemany(
            "INSERT INTO receipts VALUES(?,?,'f','{}')",
            [(uid_owner, f"agent-save:old{i:03d}") for i in range(520)],
        )
        db.commit()
    for tp, pg, pr, dbp in (("", p_home, p_prov, site.path), (pfx, page, prov, sdb)):
        for trig in ("schedule", "change", "manual"):
            kw = {"requestId": f"rk_{trig}", **({"next": now() + 3600000} if trig == "schedule" else {})}
            r1 = _save(ai_cli, tp, pg, pr, f"W-{trig}", trig, **kw)
            assert _save(ai_cli, tp, pg, pr, f"W-{trig}", trig, **kw)["id"] == r1["id"]
            _post(
                ai_cli,
                "/api/ai",
                "agent-save",
                status=409,
                prefix=tp,
                name="冲突",
                instruction="汇总",
                trigger=trig,
                **(
                    {}
                    if trig == "manual"
                    else {"pages": [pg], "enabled": True, "provider": pr, "model": "quill"}
                ),
                **kw,
            )
        with sqlite3.connect(dbp) as db:
            assert {"agent-save:rk_schedule", "agent-save:rk_change", "agent-save:rk_manual"} <= {
                r[0] for r in db.execute("SELECT request FROM receipts")
            }
    with sqlite3.connect(sdb) as db:
        assert {
            r[0]
            for r in db.execute(
                "SELECT request FROM receipts WHERE request IN ('tool:keep','ai:keep','edKeep')"
            )
        } == {"tool:keep", "ai:keep", "edKeep"}
    if native:
        return
    child = wsite.manager.resolve(wid)
    with child.db(True) as db:
        with pytest.raises(sqlite3.DatabaseError, match="not authorized"):
            db.execute("INSERT INTO receipts VALUES(?,'evil:1','f','{}')", (uid_owner,))
        with child.live.task_receipts(db), pytest.raises(sqlite3.DatabaseError, match="not authorized"):
            db.execute("UPDATE receipts SET fingerprint='x' WHERE uid=?", (uid_owner,))
    aid = _save(ai_cli, pfx, page, prov, "BgWorker")["id"]
    _post(ai_cli, "/api/ai", "agent-run", prefix=pfx, id=aid)
    job = automation.pickup(wsite)
    assert job and job["workspace_id"] == wid
    # The ASGI fixture has no native supervisor. It must fail closed before
    # reserving model quota, then send just the job reference for a new run.
    asyncio.run(automation.work(wsite, job))
    with child.db() as db:
        assert db.execute("SELECT status FROM jobs WHERE id=?", (job["id"],)).fetchone()[0] == "failed"
        assert not db.execute("SELECT 1 FROM model_usage").fetchone()
        assert not db.execute("SELECT 1 FROM chats").fetchone()
    with pytest.raises(Problem):
        child.live.authorize_model(run="unexpected", job=job["id"], version=job["updated"], access=0)

    checks = []
    def reply(operation, **payload):
        if operation == "model-access":
            checks.append(payload)
            return {"status": 200}
        return []

    monkeypatch.setattr(child.live, "exchange", reply)
    _post(ai_cli, "/api/ai", "agent-run", prefix=pfx, id=aid)
    retry = automation.pickup(wsite)
    assert retry and retry["id"] != job["id"] and retry["workspace_id"] == wid
    asyncio.run(automation.work(wsite, retry))
    assert checks
    for gate in checks:
        assert set(gate) == {"run", "job", "version", "access"}
        assert not gate["run"] and gate["job"] == retry["id"]
        assert gate["version"] == retry["updated"] and isinstance(gate["access"], int)
    with child.db() as db:
        assert (
            db.execute("SELECT status FROM jobs WHERE id=?", (retry["id"],)).fetchone()[0] == "done"
            and db.execute("SELECT COUNT(*) FROM chats").fetchone()[0] == 1
            and db.execute("SELECT COUNT(*) FROM job_notices").fetchone()[0] == 1
        )


def test_slot_wait_and_midflight_pause_reconfig_and_revocation(tmp_path, monkeypatch):
    if stc.TestClient.__name__ == "Native":
        pytest.skip("in-process semaphore race test")
    site, app, owner, wid, pfx, prov, page = _env(tmp_path)
    child = site.manager.resolve(wid)
    bob, bob_id, bob_prov = _join_bob(app, owner, pfx, page, role=5)
    site.model_slots = child.model_slots = asyncio.Semaphore(1)

    async def blocked(job, fn):
        async with site.model_slots:
            t = asyncio.create_task(automation.work(site, job))
            await asyncio.sleep(0.02)
            fn()
        await t

    def _del_bob(_):
        with child.db(True) as db:
            db.execute("DELETE FROM users WHERE id=?", (bob_id,))

    muts = [
        ("pause", lambda a: _post(bob, "/api/ai", "agent-pause", prefix=pfx, id=a), None),
        (
            "reconfig",
            lambda a: next(
                x["version"]
                for x in _save(bob, pfx, page, bob_prov, "New", id=a, instruction="new")["agents"]
                if x["id"] == a
            ),
            None,
        ),
        ("delete", lambda a: _post(bob, "/api/ai", "agent-delete", prefix=pfx, id=a), None),
        (
            "revoke",
            lambda _: _post(owner, "/api/team", "grant", prefix=pfx, page=page, target=bob_id, role=4),
            lambda: _post(owner, "/api/team", "grant", prefix=pfx, page=page, target=bob_id, role=5),
        ),
        (
            "deny",
            lambda _: _post(owner, "/api/team", "ai-policy", prefix=pfx, page=page, deny=True),
            lambda: _post(owner, "/api/team", "ai-policy", prefix=pfx, page=page, deny=False),
        ),
        (
            "demote",
            lambda _: _post(owner, "/api/team", "role", prefix=pfx, user=bob_id, kind="guest"),
            lambda: _post(owner, "/api/team", "role", prefix=pfx, user=bob_id, kind="member"),
        ),
        (
            "disable",
            lambda _: _post(owner, "/api/team", "disable", prefix=pfx, user=bob_id, disabled=True),
            lambda: (
                _post(owner, "/api/team", "disable", prefix=pfx, user=bob_id, disabled=False),
                _post(owner, "/api/team", "grant", prefix=pfx, page=page, target=bob_id, role=5),
                _post(bob, "/api/team", "login", prefix=pfx, username="bob", password=PW),
            ),
        ),
        ("remove", _del_bob, None),
    ]
    for kind, fn, restore in muts:
        aid = _save(bob, pfx, page, bob_prov, f"A-{kind}")["id"]
        _post(bob, "/api/ai", "agent-run", prefix=pfx, id=aid)
        job, calls, res = automation.pickup(site), len(site.mock.calls), {}
        asyncio.run(blocked(job, lambda f=fn, a=aid: res.setdefault("v", f(a))))
        assert len(site.mock.calls) == calls
        with child.db() as db:
            assert db.execute("SELECT COUNT(*) FROM chats").fetchone()[0] == 0
            if kind == "reconfig":
                assert (
                    load(db.execute("SELECT settings FROM agents WHERE id=?", (aid,)).fetchone()[0])[
                        "version"
                    ]
                    == res["v"]
                )
        if restore:
            restore()
    aid = _save(owner, pfx, page, prov, "Mid")["id"]
    _post(owner, "/api/ai", "agent-run", prefix=pfx, id=aid)
    job = automation.pickup(site)

    async def mid(gw, plan, *a, **kw):
        await asyncio.to_thread(_post, owner, "/api/ai", "agent-pause", prefix=pfx, id=aid)
        return "stale"

    monkeypatch.setattr(automation, "run_agent", mid)
    asyncio.run(automation.work(site, job))
    with child.db() as db:
        assert (
            db.execute("SELECT status FROM jobs WHERE id=?", (job["id"],)).fetchone()[0] == "failed"
            and db.execute("SELECT COUNT(*) FROM chats").fetchone()[0] == 0
            and db.execute("SELECT COUNT(*) FROM inbox WHERE kind='agent'").fetchone()[0] == 0
        )


def test_secondary_federated_ai_quota_and_billing_isolation(tmp_path):
    site, app, owner, wid, pfx, prov, page = _env(tmp_path)
    p_prov = _prov(owner)
    assert (
        _post(owner, "/api/ai", "test", prefix=pfx, id=prov, model="quill")["ok"] is True
        and "finished"
        in _post(owner, "/api/ai", "generate", prefix=pfx, mode="chat", pages=[page], prompt="概括")[-1]
    )
    assert (
        _post(owner, "/api/ai", "settings")["usage"] == 0
        and _post(owner, "/api/ai", "settings", prefix=pfx)["usage"] >= 2
    )
    bob, bob_id, _ = _join_bob(app, owner, pfx, page, role=4)
    aid = _save(
        owner, pfx, page, prov, "共享代理", fixed=True, events=["comment", "mention"], members=[bob_id]
    )["id"]
    owner_u = _post(owner, "/api/ai", "settings", prefix=pfx)["usage"]
    _post(
        bob,
        "/api/ai",
        "generate",
        status=403,
        prefix=pfx,
        mode="agent",
        agent=aid,
        pages=[page],
        prompt="借用",
        provider=prov,
        model="quill",
    )
    _post(
        bob,
        "/api/ai",
        "generate",
        status=403,
        prefix=pfx,
        mode="agent",
        agent=aid,
        pages=[page],
        prompt="跨空间",
        provider=p_prov,
        model="quill",
    )
    assert (
        "finished"
        in _post(
            bob, "/api/ai", "generate", prefix=pfx, mode="agent", agent=aid, pages=[page], prompt="总结"
        )[-1]
    )
    assert (
        _post(bob, "/api/ai", "settings", prefix=pfx)["usage"] >= 1
        and _post(owner, "/api/ai", "settings", prefix=pfx)["usage"] == owner_u
    )
    if stc.TestClient.__name__ != "Native":
        assert site.mock.calls[-1][2]["Authorization"] == "Bearer demo-research"
    _commit_home(bob, pfx, "Bob编辑不触发Owner代理")
    _post(bob, "/api/team", "comment", prefix=pfx, page=page, body="@共享代理 请看")
    assert _post(owner, "/api/ai", "agents", prefix=pfx)["jobs"] == []
    _post(owner, "/api/ai", "prefs", prefix=pfx, defaults={"dailyLimit": owner_u})
    _post(owner, "/api/ai", "test", status=429, prefix=pfx, id=prov, model="quill")
    _post(
        owner,
        "/api/team",
        "revoke-session",
        id=_post(owner, "/api/team", "members")["sessions"][0]["id"],
    )
    _post(owner, "/api/ai", "test", status=401, prefix=pfx, id=prov, model="quill")

@pytest.mark.parametrize("change", ["revoke", "deny", "delete-chat", "end-session", "delete-workspace"])
def test_stream_cannot_save_after_revocation(tmp_path, change):
    site, app, owner, wid, prefix, _prov_id, page = _env(tmp_path)
    # The in-process fake and the isolated Rust worker share the same
    # handshake. Buffered data can outlive the original HTTP request.
    checkpoint = getattr(site, "test_stream_checkpoint", tmp_path / "stream-checkpoint")
    checkpoint.mkdir()
    site.mock.stream_checkpoint = checkpoint
    folder = site.root / "workspaces" / wid
    caller = owner
    if change == "revoke":
        caller, member, _ = _join_bob(app, owner, prefix, page)
    if change == "end-session":
        # Keep the primary session: fallback still authenticates the same user,
        # but it must not authorize a reply started under the revoked session.
        _post(owner, "/api/team", "login", prefix=prefix, username="owner", password=PW)
        sessions = _post(owner, "/api/team", "members", prefix=prefix)["sessions"]
        assert len(sessions) == 1
    body = dict(
        action="generate", mode="chat", selected="测试文段" * 40, prompt="总结",
        pages=[page], remember=True,
    )
    if change == "deny":
        body.pop("selected")
        body.update(mode="agent", approval="readonly", agentStream=True, prompt="读一下这页")
    changed = False
    packets = []
    with caller.stream("POST", prefix + "/api/ai", json=body) as resp:
        assert resp.status_code == 200
        chat = resp.headers["x-boundless-chat-id"]
        for line in resp.iter_lines():
            if not line:
                continue
            item = json.loads(line)
            packets.append(item)
            if changed or ("text" not in item and "preview" not in item):
                continue
            with contextlib.closing(sqlite3.connect((folder / "team.sqlite3").as_uri() + "?mode=ro", uri=True)) as db:
                assert db.execute("SELECT status FROM ai_attempts WHERE chat=?", (chat,)).fetchone() == ("running",)
                assert not db.execute("SELECT 1 FROM chats WHERE id=?", (chat,)).fetchone()
            if change == "revoke":
                _post(owner, "/api/team", "grant", prefix=prefix, page=page, target=member, role=0)
            elif change == "deny":
                _post(owner, "/api/team", "ai-policy", prefix=prefix, page=page, deny=True)
            elif change == "delete-chat":
                _post(caller, "/api/ai", "delete-chat", prefix=prefix, id=chat)
            elif change == "end-session":
                _post(owner, "/api/team", "revoke-session", prefix=prefix, id=sessions[0]["id"])
            else:
                _post(owner, "/api/team", "workspace-delete", prefix=prefix, confirm="副空间")
            assert not (checkpoint / "resumed").exists()
            (checkpoint / "revoked").touch()
            changed = True
    assert (checkpoint / "resumed").is_file(), "stream did not pass the explicit revocation checkpoint"
    expected = {
        "revoke": ("权限已变化，请重新核对来源", 409),
        "deny": ("权限已变化，请重新核对来源", 409),
        "delete-chat": ("对话已关闭或执行已结束", None),
        "end-session": ("请重新登录", 401),
        "delete-workspace": ("工作空间不存在", None),
    }
    message, code = expected[change]
    assert changed and packets[-1].get("error") == message
    assert all("finished" not in packet for packet in packets)
    if change == "delete-workspace":
        with contextlib.closing(sqlite3.connect((site.root / "team.sqlite3").as_uri() + "?mode=ro", uri=True)) as db:
            assert not db.execute("SELECT 1 FROM workspaces WHERE id=?", (wid,)).fetchone()
        _post(owner, "/api/team", "sync", prefix=prefix, status=404)
        _post(owner, "/api/ai", "settings", prefix=prefix, status=404)
        assert not folder.exists(), "an interrupted request recreated the deleted workspace"
        assert _post(owner, "/api/team", "sync")["doc"]["home"]
    else:
        settings = _post(caller, "/api/ai", "settings", prefix=prefix)
        assert all(c["id"] != chat for c in settings["chats"])
        with contextlib.closing(sqlite3.connect((folder / "team.sqlite3").as_uri() + "?mode=ro", uri=True)) as db:
            assert not db.execute("SELECT 1 FROM chats WHERE id=?", (chat,)).fetchone()
            assert not db.execute("SELECT 1 FROM plans").fetchone()
            attempts = db.execute("SELECT status,summary FROM ai_attempts WHERE chat=?", (chat,)).fetchall()
            assert [(status, json.loads(summary)["code"]) for status, summary in attempts] == (
                [("error", code)] if code else []
            )


@pytest.mark.parametrize("permission_change", ["none", "before-delete", "after-delete"])
def test_primary_reply_ignores_only_registry_removal(tmp_path, permission_change):
    site, _, owner, _, prefix, *_ = _env(tmp_path)
    _prov(owner)
    checkpoint = getattr(site, "test_stream_checkpoint", tmp_path / "stream-checkpoint")
    checkpoint.mkdir()
    site.mock.stream_checkpoint = checkpoint
    primary = _post(owner, "/api/team", "sync")
    pid = primary["doc"]["home"]
    body = dict(action="generate", mode="chat", selected="示例" * 40, prompt="总结", pages=[pid], remember=True)

    def change_policy():
        # Returning the policy to its initial value must not hide a real ACL change.
        for deny in (True, False):
            _post(owner, "/api/team", "ai-policy", page=pid, deny=deny)

    packets = []
    with owner.stream("POST", "/api/ai", json=body) as response:
        assert response.status_code == 200
        for raw in response.iter_lines():
            if not raw:
                continue
            packet = json.loads(raw)
            packets.append(packet)
            if "text" not in packet or (checkpoint / "revoked").exists():
                continue
            if permission_change == "before-delete":
                change_policy()
            _post(owner, "/api/team", "workspace-delete", prefix=prefix, confirm="副空间")
            if permission_change == "after-delete":
                change_policy()
            (checkpoint / "revoked").touch()
    assert (checkpoint / "resumed").exists()
    assert _post(owner, "/api/team", "sync")["access"] > primary["access"]
    if permission_change == "none":
        assert "finished" in packets[-1]
    else:
        assert packets[-1].get("error") == "权限已变化，请重新核对来源"
        assert not any("finished" in p for p in packets)


def test_detach_while_waiting_for_supervisor_stops_model_call(tmp_path, monkeypatch):
    site, _, owner, wid, prefix, _, page = _env(tmp_path)
    child = site.manager.resolve(wid)
    removed = []

    def detach(**kw):
        # The child files outlive removal of the authoritative registry row.
        with site.db(True) as db:
            removed.append(db.execute("DELETE FROM workspaces WHERE id=?", (wid,)).rowcount)

    monkeypatch.setattr(child.live, "authorize_model", detach, raising=False)
    packets = _post(owner, "/api/ai", "generate", prefix=prefix, mode="chat",
                    prompt="总结", pages=[page], remember=True)
    assert removed == [1] and "error" in packets[-1]
    assert not site.mock.calls, "detached workspace must not reach the provider"
    assert child._deleted and wid not in site.manager.sites
    with contextlib.closing(sqlite3.connect(child.path.as_uri() + "?mode=ro", uri=True)) as db:
        assert not db.execute("SELECT 1 FROM model_usage").fetchone()


def test_unregistered_workspace_rolls_back_pending_reply(tmp_path, monkeypatch):
    """Deletion removes the registry entry before unlinking a secondary database."""
    from team import ai

    site, _, owner, wid, prefix, _, page = _env(tmp_path)
    original = ai.store_chat
    removed = []

    def detach_after_staging(*args, **kwargs):
        result = original(*args, **kwargs)
        with site.db(True) as primary:
            removed.append(primary.execute("DELETE FROM workspaces WHERE id=?", (wid,)).rowcount)
        return result

    monkeypatch.setattr(ai, "store_chat", detach_after_staging)
    packets = _post(owner, "/api/ai", "generate", prefix=prefix, mode="chat",
                    prompt="总结", pages=[page], remember=True)
    assert removed == [1] and "error" in packets[-1]
    assert all("finished" not in item for item in packets)
    path = site.root / "workspaces" / wid / "team.sqlite3"
    with contextlib.closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        assert not db.execute("SELECT 1 FROM chats").fetchone()
        assert not db.execute("SELECT 1 FROM ai_attempts WHERE status='done'").fetchone()


def test_paused_job_cannot_spend_budget_between_preflight_and_reserve(tmp_path, monkeypatch):
    site, _app, owner, wid, prefix, provider, page = _env(tmp_path)
    aid = _save(owner, prefix, page, provider)["id"]
    _post(owner, "/api/ai", "agent-run", prefix=prefix, id=aid)
    job = automation.pickup(site)
    assert job and job["agent"] == aid
    path = site.root / "workspaces" / wid / "team.sqlite3"
    run = automation.run_agent

    async def pause(gateway, *args, **kwargs):
        with sqlite3.connect(path) as db:
            db.execute("UPDATE jobs SET status='paused' WHERE id=?", (job["id"],))
        return await run(gateway, *args, **kwargs)

    monkeypatch.setattr(automation, "run_agent", pause)
    asyncio.run(automation.work(site, job))
    assert not site.mock.calls
    with sqlite3.connect(path) as db:
        assert db.execute("SELECT status FROM jobs WHERE id=?", (job["id"],)).fetchone()[0] == "paused"
        assert not db.execute("SELECT 1 FROM model_usage").fetchone()
        assert not db.execute("SELECT 1 FROM chats").fetchone()


def test_boot_cleanup_respects_active_requests_started_after_cutoff(tmp_path):
    site, _app, owner, *_ = _env(tmp_path)
    user = _post(owner, "/api/team", "me")["user"]["id"]
    cutoff = now()
    with site.db(True) as db:
        for key, started in [("old", cutoff - 1), ("new", cutoff + 1)]:
            db.execute(
                "INSERT INTO ai_attempts VALUES(?,?,?,?,'agent','running','{}')",
                (key, user, key, started),
            )
            db.execute(
                "INSERT INTO agent_runs(id,agent,runner,started,status) VALUES(?,'fixture',?,?,'running')",
                (key, user, started),
            )
    automation.recover_site(site, boot_stamp=cutoff)
    expected = {"old": "interrupted", "new": "running"}
    with site.db() as db:
        assert dict(db.execute("SELECT id,status FROM ai_attempts")) == expected
        assert dict(db.execute("SELECT id,status FROM agent_runs")) == expected


@pytest.mark.parametrize(
    "event", ["demote", "readonly", "grant-change", "delete-chat", "title-change", "read-only-question"]
)
def test_sourceless_edit_rechecks_while_waiting_for_model(tmp_path, event):
    """Change policy after planning and before reserve, without sleeping or network I/O."""
    from contextlib import asynccontextmanager

    site, app, owner, wid, prefix, _, page = _env(tmp_path)
    bob, user_id, _ = _join_bob(app, owner, prefix, page)
    child = site.manager.resolve(wid)
    changes = []

    @asynccontextmanager
    async def slot():
        if event in ("readonly", "read-only-question"):
            _post(bob, "/api/ai", "prefs", prefix=prefix, defaults={"approval": "readonly"})
        elif event == "demote":
            _post(owner, "/api/team", "role", prefix=prefix, user=user_id, kind="guest")
        elif event == "delete-chat":
            with child.db() as db:
                chat, = db.execute(
                    "SELECT chat FROM ai_attempts WHERE user=? AND status='running'", (user_id,)
                ).fetchone()
            _post(bob, "/api/ai", "delete-chat", prefix=prefix, id=chat)
        elif event == "grant-change":
            # A change to the access epoch would invalidate a write at submission.
            _post(owner, "/api/team", "grant", prefix=prefix, target=user_id, page=page, role=1)
        else:
            _commit_home(owner, prefix, title="不影响新建页面的普通改名")
        changes.append(event)
        yield

    site.model_slots = child.model_slots = slot()
    question = event == "read-only-question"
    packets = _post(
        bob, "/api/ai", "generate", prefix=prefix, mode="agent", remember=True,
        approval="readonly" if question else "ask",
        prompt="介绍一下写作方法" if question else "创建一个新页面，标题为读书笔记",
    )
    assert changes == [event]
    with child.db() as db:
        billed = db.execute("SELECT COUNT(*) FROM model_usage WHERE user=?", (user_id,)).fetchone()[0]
        saved = db.execute("SELECT COUNT(*) FROM chats WHERE user=?", (user_id,)).fetchone()[0]
        plans = db.execute("SELECT COUNT(*) FROM plans WHERE user=?", (user_id,)).fetchone()[0]
    if event in ("demote", "readonly", "grant-change", "delete-chat"):
        assert "error" in packets[-1]
        assert not site.mock.calls and (billed, saved, plans) == (0, 0, 0)
    else:
        assert "finished" in packets[-1], packets[-1]
        assert billed == len(site.mock.calls) > 0 and saved == 1
        assert plans == (0 if question else 1)
