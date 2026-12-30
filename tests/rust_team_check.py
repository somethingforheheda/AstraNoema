"""Check worker enable/disable and restart using only disposable SQLite and HTTP."""

from __future__ import annotations

import hashlib
import os
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "tests/team")]
import test_oauth as oauth
from conftest import PW, commit, post

from lab.team_process import running
from notebook_api import make_block, make_page
from team.core import uid

BIN = Path(os.environ.get("BOUNDLESS_TEAM_BIN", ROOT / "rust/target/release/boundless-team")).resolve()
PRIOR = Path(os.environ.get('BOUNDLESS_PRIOR_BIN', BIN)).resolve()
PART = 4194304


def port():
    with socket.socket() as p:
        p.bind(("127.0.0.1", 0))
        return p.getsockname()[1]


def staged_upload(client, index):
    content = (b"a" * PART, b"finish")
    key = hashlib.sha256(b"".join(hashlib.sha256(piece).digest() for piece in content)).hexdigest()
    start = index * PART
    path = "/api/uploads/" + key
    assert client.get(path).json()["offset"] == start
    piece = content[index]
    response = client.put(
        path,
        content=piece,
        headers={
            "Content-Range": f"bytes {start}-{start + len(piece) - 1}/{PART + 6}",
            "Content-Type": "video/mp4",
        },
    )
    response.raise_for_status()
    return response.json()


def rpc(client, token, method, args):
    r = client.post(
        "/mcp",
        headers={
            "Authorization": "Bearer " + token,
            "MCP-Protocol-Version": "2025-11-25",
            "Accept": "application/json, text/event-stream",
        },
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": method, "arguments": args},
        },
    )
    assert r.status_code == 200
    result = r.json()["result"]
    assert not result["isError"], (method, result["structuredContent"].get("status"))
    return result["structuredContent"]


def check_file(client, asset, suffix, prefix=""):
    path = prefix + "/api/assets/" + asset
    assert client.head(path).status_code == 200
    response = client.get(path, headers={"Range": f"bytes=-{len(suffix)}"})
    assert response.status_code == 206 and response.content == suffix
    assert client.get(path, headers={"Range": "bytes=99999999-"}).status_code == 416


def integrity(data):
    for name in ["team.sqlite3", "files/notebook.sqlite3"]:
        with sqlite3.connect((data / name).as_uri() + "?mode=ro", uri=True) as db:
            assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
            assert not db.execute("PRAGMA foreign_key_check").fetchall()
        db.close()


def ai_handoff(data):
    """Exercise sealed pending plans and undo receipts in both directions."""
    from conftest import request
    from team.core import Site

    p = port()
    origin = f"http://127.0.0.1:{p}"
    headers = {"Origin": origin, "X-Boundless": "1"}

    def proposal(client, pid):
        packets = request(client, "generate", mode="agent", pages=[pid], prompt="追加一段文字", remember=True)
        result = packets[-1]["finished"]
        assert not result["plan"].get("automatic")
        return result["chat"], result["plan"]["id"]

    def verify(client, chat, key, status):
        messages = request(client, "chat", id=chat)["messages"]
        assert len(messages) == 2
        card = messages[-1]["plan"]
        assert card["id"] == key and card.get("status") == status

    with running(data, p, binary=BIN, mock=True), httpx.Client(
        base_url=origin, headers=headers, trust_env=False, timeout=30
    ) as browser:
        site = Site(data, origin=origin, lab=True)
        post(browser, "setup", username="migration", password=PW)
        request(browser, "provider", name="Local fixture", base="https://provider.example/v1",
                secret="demo-writing", models=["quill"], defaults={"agent": {"model": "quill"}})
        state = post(browser, "sync")
        pid = state["doc"]["home"]
        first = make_page("历史回执", pid, markdown="保留内容")
        commit(browser, state, {first["id"]: first})
        other = first["id"]
        legacy = proposal(browser, other)
        request(browser, "approve", id=legacy[1])
        # Old receipts did not carry either of these fields. Keep the encrypted
        # conversation as the only evidence identifying the appended blocks.
        with site.db(True) as db:
            blob = db.execute("SELECT data FROM ai_undo WHERE id=?", (legacy[1],)).fetchone()[0]
            undo = site.open(blob)
            undo.pop("source", None)
            undo.pop("appendStarts", None)
            db.execute("UPDATE ai_undo SET data=? WHERE id=?", (site.seal(undo), legacy[1]))
        older = proposal(browser, pid)
        cookies = dict(browser.cookies)

    with running(data, p, binary=BIN, mock=True), httpx.Client(
        base_url=origin, headers=headers, cookies=cookies, trust_env=False, timeout=30
    ) as user:
        state = post(user, "sync")
        page = state["doc"]["pages"][other]
        page["blocks"][0]["html"] = "后续编辑"
        commit(user, state, {other: page})
        request(user, "undo", id=legacy[1])
        verify(user, *legacy, "已撤销")
        page = post(user, "sync")["doc"]["pages"][other]
        assert [b["html"] for b in page["blocks"]] == ["后续编辑"]
        request(user, "approve", id=older[1])
        request(user, "approve", 409, id=older[1])
        verify(user, *older, "已执行")
        newer = proposal(user, other)
        after = post(user, "sync")
        assert "追加的内容" in str(after["doc"]["pages"][pid])
        cookies = dict(user.cookies)

    with running(data, p, binary=BIN, mock=True), httpx.Client(
        base_url=origin, headers=headers, trust_env=False, timeout=30
    ) as browser:
        browser.cookies.update(cookies)
        assert post(browser, "sync")["doc"] == after["doc"]
        request(browser, "undo", id=older[1])
        request(browser, "undo", 409, id=older[1])
        verify(browser, *older, "已撤销")
        request(browser, "approve", id=newer[1])
        verify(browser, *newer, "已执行")
        pages = post(browser, "sync")["doc"]["pages"]
        assert "追加的内容" not in str(pages[pid])
        assert [b["html"] for b in pages[other]["blocks"]] == ["后续编辑", "追加的内容"]
    integrity(data)
    print("PASS AI pending plans, old undo envelopes, later edits, conversations and rollback")


def workspace_job_handoff(data):
    """Queue work in a real secondary site, then reopen a pre-upgrade backlog."""
    p = port()
    origin = f"http://127.0.0.1:{p}"
    headers = {"Origin": origin, "X-Boundless": "1"}
    with httpx.Client(base_url=origin, headers=headers, trust_env=False, timeout=25) as c:
        with running(data, p, binary=BIN, mock=True):
            post(c, "setup", username="scheduler", password=PW)
            wid = post(c, "workspace-create", name="Child")["id"]
            prefix = f"/w/{wid}"

            def ai(action, **body):
                r = c.post(prefix + "/api/ai", json=dict(action=action, **body))
                assert r.status_code == 200, (action, r.status_code)
                return r.json()

            before = post(c, "sync", path=prefix)
            pid = before["doc"]["home"]
            provider = ai("provider", name="Fixture", base="https://provider.example/v1",
                          secret="demo-writing", models=["quill"], defaults={"agent": {"model": "quill"}})
            settings = dict(
                requestId=uid(), name="Summaries", trigger="change", instruction="总结工作",
                pages=[pid], enabled=True, provider=provider["providers"][0]["id"], model="quill",
            )
            agent = ai("agent-save", **settings)["id"]
            assert ai("agent-save", **settings)["id"] == agent
            page = before["doc"]["pages"][pid]
            page["title"] = "Secondary change"
            commit(c, before, {pid: page}, path=prefix)
            deadline = time.monotonic() + 15
            while True:
                jobs = ai("agents")["jobs"]
                assert len(jobs) == 1 and jobs[0]["agent"] == agent
                if jobs[0]["status"] == "done":
                    break
                assert jobs[0]["status"] in ("queued", "running") and time.monotonic() < deadline
                time.sleep(0.25)
            messages = ai("chat", id=jobs[0]["info"])["messages"]
            assert messages[-1]["readonly"] is True and messages[-1]["role"] == "assistant"
            assert post(c, "sync", path=prefix)["rev"] == before["rev"] + 1
            assert c.post("/api/ai", json={"action": "agents"}).json()["jobs"] == []

        # Simulate this disposable workspace last being opened by a build
        # without secondary scheduling. A queued change must never be sent.
        child = data / "workspaces" / wid
        with sqlite3.connect(child / "team.sqlite3") as db:
            db.execute("DELETE FROM meta WHERE k='automation_secondary_ready'")
            db.execute("INSERT INTO jobs VALUES(?,?,?,'queued','',NULL)", (uid(), agent, int(time.time() * 1000)))
        db.close()
        with running(data, p, binary=BIN, mock=True):
            result = ai("agents")
            assert not result["agents"][0]["enabled"] and result["agents"][0]["needsReview"]
            assert sorted(job["status"] for job in result["jobs"]) == ["done", "paused"]
            assert post(c, "sync", path=prefix)["rev"] == before["rev"] + 1
        integrity(child)
    print("PASS secondary scheduler, task identity, isolated result and paused legacy backlog")


def check_handoff_retry(user, req, ack):
    # Replay the same commit after changing engines. The transport may have
    # rearranged the outer fields, but the operation itself must still match.
    rev = post(user, "sync")["rev"]
    reordered = dict(reversed(list(req.items())))
    for payload in (req, reordered):
        replay = post(user, "commit", **payload)
        assert replay["duplicate"] and replay["commit"] == ack["commit"]
        assert "envelope" not in replay
    post(user, "commit", 409, **reordered, label="Different operation")
    assert post(user, "sync")["rev"] == rev


def handoff(data):
    p = port()
    origin = f"http://127.0.0.1:{p}"
    oauth.ORIGIN = origin
    oauth.RESOURCE = origin + "/mcp"
    headers = {"Origin": origin, "X-Boundless": "1"}
    with (
        httpx.Client(base_url=origin, headers=headers, trust_env=False, timeout=25) as user,
        httpx.Client(base_url=origin, trust_env=False, timeout=25) as mcp,
        httpx.Client(base_url=origin, headers=headers, trust_env=False, timeout=25) as visitor,
    ):
        with running(data, p, binary=PRIOR):
            post(user, "setup", username="handoff", password=PW)
            state = post(user, "sync")
            pid = state["doc"]["home"]
            private = make_page("Hidden", markdown="Private sample")
            commit(user, state, {private["id"]: private})
            post(user, "link", page=pid, role=1)
            path = "/s/" + post(user, "sharing", page=pid)["public"]["code"]
            assert visitor.get(path + "/").status_code == 200
            guest = post(visitor, "sync", path=path)
            client = oauth.register(mcp)
            key = oauth.authorize(user, client)
            consent = post(
                user,
                "oauth-decide",
                id=key,
                allow=True,
                grant={"all": True, "rights": ["read", "update", "search"]},
            )
            code = parse_qs(urlsplit(consent["redirect"]).query)["code"][0]
            auth = oauth.exchange(mcp, client, code)
            assert rpc(mcp, auth["access_token"], "workspace_info", {})["page_count"] == 2
            api_token = post(user, "api-create", name="transition", write=True)["token"]
            first = {"request_id": uid(), "page_id": private["id"], "markdown": "临时测试 🌷"}
            reply = rpc(mcp, auth["access_token"], "append_markdown", first)
            assert reply["activityId"]
            assert staged_upload(user, 0)["offset"] == PART
            state = post(user, "sync")
            page = state["doc"]["pages"][private["id"]]
            page["blocks"].append(make_block("text", "Before restart"))
            req = {
                "request": uid(),
                "versions": state["versions"],
                "delta": {"pages": {page["id"]: page}},
                "since": state["rev"],
                "access": state["access"],
            }
            ack = post(user, "commit", **req)
            before = post(user, "sync")
        integrity(data)
        print("PASS Without AI, private and published pages, PAT, OAuth, multipart prefix")
        with running(data, p, binary=BIN, mock=True):
            assert user.get("/").headers["x-boundless-engine"] == "rust"
            new = post(user, "sync")
            for field in ("doc", "access", "rev", "user", "versions", "roles", "owners", "published"):
                assert before[field] == new[field], field
            assert post(visitor, "sync", path=path)["doc"] == guest["doc"]
            check_handoff_retry(user, req, ack)
            assert rpc(mcp, auth["access_token"], "append_markdown", first)["replayed"]
            auth = oauth.refresh(mcp, client, auth["refresh_token"])
            last = {"request_id": uid(), "page_id": private["id"], "markdown": "Rust handoff 💡"}
            assert rpc(mcp, auth["access_token"], "append_markdown", last)["activityId"]
            asset = staged_upload(user, 1)["id"]
            check_file(user, asset, b"finish")
            assert visitor.get(path + "/api/assets/" + asset).status_code == 404
            state = post(user, "sync")
            page = state["doc"]["pages"][pid]
            page["blocks"].append(make_block("video", media={"asset": asset, "mime": "video/mp4"}))
            req = {
                "request": uid(),
                "versions": state["versions"],
                "delta": {"pages": {pid: page}},
                "since": state["rev"],
                "access": state["access"],
            }
            ack = post(user, "commit", **req)
            check_file(visitor, asset, b"finish", path)
            public = post(visitor, "sync", path=path)
            assert private["id"] not in str(public)
            before = post(user, "sync")
            assert user.post("/api/ai", json={"action": "settings"}).status_code == 200
        integrity(data)
        print("PASS Rust reopens sessions, grants, editor and MCP receipts, completes upload")
        with running(data, p, binary=PRIOR):
            new = post(user, "sync")
            for field in ("doc", "access", "rev", "user", "versions", "roles", "owners", "published"):
                assert before[field] == new[field], field
            check_handoff_retry(user, req, ack)
            assert post(visitor, "sync", path=path)["doc"] == public["doc"]
            assert rpc(mcp, auth["access_token"], "append_markdown", last)["replayed"]
            auth = oauth.refresh(mcp, client, auth["refresh_token"])
            assert (
                "Rust handoff"
                in rpc(mcp, auth["access_token"], "get_page", {"page_id": private["id"]})["markdown"]
            )
            check_file(user, asset, b"finish")
            assert user.get("/api/assets/" + asset).content == b"a" * PART + b"finish"
            post(user, "link", page=pid, role=0)
            post(visitor, "sync", 410, path=path)
        integrity(data)
        print("PASS Without AI again, sessions, OAuth refresh, attachments and exactly-once retries")
    return api_token


@contextmanager
def proxy(data, web, cli):
    args = [
        str(BIN),
        "--root",
        str(ROOT),
        "--web-port",
        str(web),
        "--cli-port",
        str(cli),
        "--data",
        str(data),
        "--ai-python",
        sys.executable,
        "--origin",
        "https://demo.example",
    ]
    proc = subprocess.Popen(
        args, cwd=ROOT, env={k: v for k, v in os.environ.items() if not k.startswith("BOUNDLESS_")}
    )
    try:
        for _ in range(300):
            assert proc.poll() is None
            try:
                socket.create_connection(("127.0.0.1", web), timeout=0.15).close()
                break
            except OSError:
                time.sleep(0.025)
        else:
            raise TimeoutError("Proxy startup failed")
        yield proc
    finally:
        proc.terminate()
        proc.wait(timeout=20)


def production_contract(data, key):
    web, cli = port(), port()
    while cli == web:
        cli = port()
    origin = "https://demo.example"
    headers = {"Host": "demo.example", "Origin": origin, "X-Real-IP": "192.0.2.45", "X-Boundless": "1"}
    pat = {"Authorization": "Bearer " + key}
    with (
        proxy(data, web, cli) as proc,
        httpx.Client(base_url=f"http://127.0.0.1:{web}", headers=headers, trust_env=False, timeout=20) as c,
        httpx.Client(
            base_url=f"http://127.0.0.1:{cli}", headers={"X-Boundless": "1"}, trust_env=False
        ) as private,
    ):
        assert private.get("/").headers["location"] == origin + "/"
        assert private.get("/api/v1/tools").status_code == 401
        assert private.get("/api/v1/tools", headers=pat).status_code == 200
        assert private.get("/api/v1/tools", headers={**pat, "Origin": origin}).status_code == 403
        assert private.post("/api/team", headers=pat, json={"action": "sync"}).status_code == 404
        assert c.get("/api/v1/tools", headers=pat).status_code == 404
        assert c.get("/mode.json", headers={"Host": "other.example"}).status_code == 404
        assert c.get("/mode.json", headers={"Origin": "https://other.example"}).status_code == 403
        assert c.post("/api/ai", json={"action": "settings"}).status_code == 401
        resp = c.post("/api/team", json={"action": "login", "username": "handoff", "password": PW})
        assert resp.status_code == 200
        value = resp.headers["set-cookie"]
        assert value.startswith("__Secure-") and all(
            k in value for k in ("HttpOnly", "Secure", "SameSite=Lax")
        )
        c.headers["cookie"] = value.split(";", 1)[0]
        uid = post(c, "sync")["user"]["id"]
        assert c.post("/api/ai", json={"action": "settings"}).status_code == 200
        assert c.post("/api/ai", headers={"X-Actor": "other"}, json={"action": "settings"}).status_code in (
            401,
            403,
            409,
        )
        print("PASS browser and CLI isolation, secure proxy cookies, worker authorization")
        # This process was created above, and its only child is its own disposable worker.
        children = subprocess.check_output(["pgrep", "-P", str(proc.pid)]).split()
        assert len(children) == 1 and proc.poll() is None
        os.kill(int(children[0]), signal.SIGKILL)
        time.sleep(0.1)
        state = post(c, "sync")
        assert state["user"]["id"] == uid
        pid = state["doc"]["home"]
        page = state["doc"]["pages"][pid]
        page["title"] = "Editing while the worker restarts"
        commit(c, state, {pid: page})
        statuses = []
        for _ in range(100):
            status = c.post("/api/ai", json={"action": "settings"}).status_code
            statuses.append(status)
            if status == 200:
                break
            time.sleep(0.1)
        assert statuses[-1] == 200 and set(statuses) <= {200, 503}
        after = post(c, "sync")
        assert after["user"]["id"] == uid and after["doc"]["pages"][pid]["title"] == page["title"]
        post(c, "logout")
        assert c.post("/api/ai", json={"action": "settings"}).status_code == 401
        print("PASS worker restart while native editing remains available and logout takes effect")
    integrity(data)


if __name__ == "__main__":
    assert BIN.is_file(), "Set BOUNDLESS_TEAM_BIN to a built team binary"
    with tempfile.TemporaryDirectory(prefix="boundless-transition-") as tmp:
        folder = Path(tmp)
        ai_handoff(folder / "handoff-ai")
        workspace_job_handoff(folder / "jobs")
        data = folder / "workspace"
        token = handoff(data)
        production_contract(data, token)
