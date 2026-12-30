"""Real site registration, workspace sessions and scheduled AI, using the in-process fake model."""

import asyncio
import re

import pytest
from conftest import ORIGIN, PW, add, connect, post

from lab.fake_provider import Fake
from team import automation
from team.access import account
from native import Site
from team.core import Actor, Problem, now
from native import app_for
from team.usage import guard


def site_request(client, action, actor="", **data):
    response = client.post(
        "/api/site", json={"action": action, **data}, headers={"X-Actor": actor} if actor else {}
    )
    assert response.status_code == 200, action
    return response.json()


def ai(client, prefix, action, **data):
    response = client.post(prefix + "/api/ai", json={"action": action, **data})
    assert response.status_code == 200, action
    return response.json()


@pytest.fixture
def service(tmp_path):
    # Poll only when the test asks. No background thread may race a scheduled job.
    site = Site(tmp_path / "primary", origin=ORIGIN, lab=True)
    site.mock = Fake()
    app = app_for(site)
    admin = connect(app)
    post(admin, "setup", username="admin", password=PW)
    owner = post(admin, "me")["user"]["id"]
    site_request(admin, "admin-settings", actor=owner, registration="open")
    return site, app, admin, owner


def provider(client, prefix):
    return ai(
        client, prefix, "provider", name="test", base="https://provider.example/v1",
        secret="demo-writing", models=["quill"], defaults={
            "chat": {"model":"quill"}, "agent":{"model":"quill"}, "audio":{"model":"quill"}
        },
    )["providers"][0]["id"]


def test_private_account_can_use_own_provider_without_primary_membership(service):
    site, app, _, _ = service
    client = connect(app)
    question = site_request(client, "challenge")
    answer = sum(map(int, re.findall(r"[0-9]+", question["alternative"])))
    result = site_request(client, "register", username="self.user", password=PW,
                          challengeId=question["challengeId"], answer=str(answer))
    prefix = result["redirect"].rstrip("/")
    user = post(client, "me", path=prefix)["user"]["id"]
    with site.db() as db:
        assert not db.execute("SELECT 1 FROM users WHERE id=?", (user,)).fetchone()
    child = site.manager.resolve(prefix.split("/")[-1])
    assert child.mock is site.mock
    configured = provider(client, prefix)
    assert "quill" in ai(client, prefix, "models", id=configured)["models"]
    assert ai(client, prefix, "test", id=configured, model="quill")["ok"]
    with child.db() as db:
        assert db.execute("SELECT COUNT(*) FROM model_usage WHERE user=?", (user,)).fetchone()[0] == 1


@pytest.fixture
def member_home(service):
    site, app, admin, owner = service
    member = add(app, admin, "invited.member")
    wid = post(member, "workspace-create", name="合成工作空间")["id"]
    child = site.manager.resolve(wid)
    assert child.mock is site.mock
    prefix = "/w/" + wid
    state = post(member, "sync", path=prefix)
    user = state["user"]["id"]

    def ban(value):
        site_request(admin, "admin-ban", actor=owner, user=user, banned=value)

    return site, child, member, prefix, user, state["doc"]["home"], ban


@pytest.mark.parametrize("phase", ["control", "due", "queued", "claimed", "reply", "unbanned"])
def test_ban_fences_scheduled_work_at_each_stage(member_home, monkeypatch, phase):
    site, child, member, prefix, user, page, ban = member_home
    task = ai(
        member, prefix, "agent-save", name="例行任务", instruction="汇总本页", trigger="schedule",
        routine=True, pages=[page], interval=1440, enabled=True, provider=provider(member, prefix),
        model="quill", next=now()-10_000,
    )["id"]
    if phase == "queued":
        ai(member, prefix, "agent-run", id=task)
    if phase in ("due", "queued"):
        ban(True)
    job = automation.pickup(site)
    if phase in ("claimed", "unbanned"):
        ban(True)
        if phase == "unbanned":
            ban(False)
    if phase == "reply":
        async def synthetic_completion(*args, **kwargs):
            ban(True)
            return "Synthetic response"
        monkeypatch.setattr(automation, "run_agent", synthetic_completion)
    if phase not in ("due", "queued"):
        assert job and job["user"] == user and job["agent"] == task
    if job:
        asyncio.run(automation.work(site, job))
    with child.db() as db:
        states = [row[0] for row in db.execute("SELECT status FROM jobs WHERE agent=?", (task,))]
        chats = db.execute("SELECT COUNT(*) FROM chats WHERE user=?", (user,)).fetchone()[0]
        usage = db.execute("SELECT COUNT(*) FROM model_usage WHERE user=?", (user,)).fetchone()[0]
    if phase == "control":
        assert chats == 1 and usage and site.mock.calls and states == ["done"]
    else:
        assert chats == 0 and usage == 0 and not site.mock.calls
        assert not {"running", "done", "queued"}.intersection(states)
        if phase in ("due", "queued"):
            assert job is None


def test_ban_rechecks_pending_local_ai_requests_and_does_not_restore_old_session(service, member_home):
    _, app, _, _ = service
    site, child, _, prefix, user, _, ban = member_home
    local = connect(app)
    post(local, "login", path=prefix, username="invited.member", password=PW)
    assert post(local,"me",path=prefix)["user"]["id"] == user
    with child.db() as db:
        local_sid = db.execute("SELECT sid FROM sessions WHERE user=?", (user,)).fetchone()[0]
        person = account(db, user)
        actor = Actor(person.id, person.name, person.kind, local_sid)
        pending = [guard(child,db,actor,None,category) for category in ("models", "chat", "audio")]
    pending[0]()
    for value in (True, False):
        ban(value)
        post(local,"me",path=prefix,status=401)
        for reserve in pending:
            with pytest.raises(Problem) as exc:
                reserve()
            assert exc.value.status == 401
    assert not site.mock.calls
    with child.db() as db:
        assert db.execute("SELECT COUNT(*) FROM model_usage").fetchone()[0] == 0
    post(local, "login", path=prefix, username="invited.member", password=PW)
    assert post(local,"me",path=prefix)["user"]["id"] == user
