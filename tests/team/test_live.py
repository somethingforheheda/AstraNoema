"""Real ASGI sessions with two independent identities on one origin."""

import pytest
from conftest import ORIGIN, add, commit, post, public
from starlette.websockets import WebSocketDisconnect

from notebook_api import make_page
from team.core import uid


def test_socket_presence_is_scoped_and_only_signals_changes(server):
    app, c, _ = server
    original = post(c, "sync")
    pid = original["doc"]["home"]
    _, path, _ = public(app, c, pid)
    # The regular account and a link identity can coexist in the very same browser.
    assert c.get(path + "/").status_code == 200
    external = post(c, "sync", path=path)
    owner = original["user"]["id"]
    visitor = external["user"]["id"]
    bid = external["doc"]["pages"][pid]["blocks"][0]["id"]
    assert owner != visitor
    with c.websocket_connect("/live", headers={"origin": ORIGIN}) as regular:
        regular.send_json(dict(page=pid, user=owner, block=bid, start=1, end=4))
        packet = regular.receive_json()
        assert packet["presence"][0]["id"] == owner
        with c.websocket_connect(path + "/live", headers={"origin": ORIGIN}) as other:
            other.send_json(dict(page=pid, user=visitor, block=bid, start=0, end=2))
            packet = other.receive_json()
            assert len(packet["presence"]) == 2 and owner not in str(packet)
            assert visitor in str(packet) and packet["page"] == pid
            assert any(p["start"] == 1 and p["end"] == 4 for p in packet["presence"])
            page = original["doc"]["pages"][pid]
            page["title"] = "不得通过信号广播的标题"
            commit(c, original, {pid: page})
            signal = other.receive_json()
            assert "sync" in signal["events"] and "不得通过" not in str(signal)
            updates = post(c, "sync", path=path, since=external["rev"], access=external["access"])
            assert updates["doc"]["pages"][pid]["title"] == page["title"]
            post(c, "link", page=pid, role=0)
            assert "sync" in other.receive_json()["events"]
            post(c, "sync", 410, path)
    with pytest.raises(WebSocketDisconnect):
        with c.websocket_connect(path + "/live", headers={"origin": ORIGIN}):
            pass
    assert post(c, "me")["user"]["id"] == owner


def test_reconnect_lost_ack_and_revoke_while_editing(server):
    app, c, _ = server
    pid = post(c, "sync")["doc"]["home"]
    member = add(app, c, "collaborator")
    tag = post(member, "me")["user"]["id"]
    post(c, "grant", page=pid, target=tag, role=4)
    # The member goes offline and appends a suffix. Someone else prepends a prefix.
    local = post(member, "sync")
    remote = post(c, "sync")
    original = remote["doc"]["pages"][pid]["blocks"][0]["html"]
    remote_page = remote["doc"]["pages"][pid]
    remote_page["blocks"][0]["html"] = "最新 · " + original
    commit(c, remote, {pid: remote_page})
    page = local["doc"]["pages"][pid]
    page["blocks"][0]["html"] = original + " · 离线草稿"
    args = dict(
        request=uid(),
        versions=local["versions"],
        delta={"pages": {pid: page}},
        since=local["rev"],
        access=local["access"],
    )
    first = post(member, "commit", **args)
    retry = post(member, "commit", **args)
    assert first["commit"] == retry["commit"] and retry["duplicate"]
    assert retry["doc"]["pages"][pid]["blocks"][0]["html"] == "最新 · " + original + " · 离线草稿"
    post(c, "grant", page=pid, target=tag, role=0)
    again = post(member, "commit", **args)
    assert again["full"] and pid not in str(again)
    unread = post(member, "sync", since=first["rev"], access=local["access"])
    assert unread["full"] and pid not in str(unread)
    args["request"] = uid()
    post(member, "commit", 403, **args)
    assert len(post(c, "history", page=pid)["history"]) == 3


def test_same_account_device_revoke_and_token_cannot_change_password(server):
    from conftest import PW, connect

    app, c, _ = server
    second = connect(app)
    post(second, "login", username="owner", password=PW)
    devices = post(c, "members")["sessions"]
    assert len(devices) == 2
    key = next(d["id"] for d in devices if not d["current"])
    post(c, "revoke-session", id=key)
    post(second, "sync", 401)
    token = post(c, "api-create", name="demo", write=True)["token"]
    from starlette.testclient import TestClient

    bearer = TestClient(app, headers={"Authorization": "Bearer " + token, "X-Boundless": "1"})
    post(bearer, "password", 403, old=PW, password="temporary-test-password")
    post(c, "me")


def test_private_history_cannot_be_revealed_by_stale_link(server):
    app, c, _ = server
    a = post(c, "sync")
    pid = a["doc"]["home"]
    child = make_page("子页面", pid, markdown="仅内部")
    commit(c, a, {child["id"]: child})
    g, path, active = public(app, c, pid, children=True)
    assert child["id"] in active["doc"]["pages"]
    post(c, "inherit", page=child["id"], on=False)
    next_state = post(g, "sync", path=path, since=active["rev"], access=active["access"])
    assert next_state["full"] and child["id"] not in str(next_state)
    a = post(c, "sync")
    p = a["doc"]["pages"][pid]
    p["trash"] = 123
    commit(c, a, {pid: p})
    assert g.get(path + "/").status_code == 410
    post(g, "sync", 410, path)


def test_proxy_origin_is_optional_and_browser_auth_remains_separate(server):
    import argparse

    from conftest import PW
    from starlette.testclient import TestClient

    from team.__main__ import served_origin

    for url in [
        "http://demo.example",
        "https://demo.example/private",
        "https://a@b.example",
        "https://a.example:70000",
        "https://example.org?token=abc",
    ]:
        with pytest.raises(argparse.ArgumentTypeError):
            served_origin(url)
    origin = served_origin("https://Demo.example:443/")
    assert origin == "https://demo.example"
    app, owner, site = server
    key = post(owner, "api-create", name="local tool")["token"]
    site.origin = origin
    site.secure = True
    site.cli_host = "127.0.0.1:29664"
    cli = TestClient(
        app, client=("127.0.0.1", 123), base_url="http://127.0.0.1:29664", headers={"X-Boundless": "1"}
    )
    assert cli.get("/mode.json").json()["team"]
    assert cli.get("/").status_code == 403
    assert cli.get("/api/v1/tools").status_code == 403
    assert cli.get("/api/v1/tools", headers={"Authorization": "Bearer " + key}).status_code == 200
    post(cli, "login", 403, username="owner", password=PW)
    proxy = TestClient(app, base_url=origin, headers={"X-Boundless": "1", "Origin": origin})
    res = proxy.post("/api/team", json=dict(action="login", username="owner", password=PW))
    assert (
        res.status_code == 200
        and "Secure" in res.headers["set-cookie"]
        and "HttpOnly" in res.headers["set-cookie"]
    )
    assert post(proxy, "sync")["user"]["kind"] == "owner"
    assert (
        proxy.post(
            "/api/team", json={"action": "me"}, headers={"Origin": "https://else.example"}
        ).status_code
        == 403
    )


def test_static_assets_use_etag_revalidation_while_api_stays_no_store(server):
    _, owner, _ = server
    r = owner.get("/team.js")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "public, max-age=0, must-revalidate"
    etag = r.headers["etag"]
    assert etag.startswith('"') and etag.endswith('"')
    assert owner.get("/team.js", headers={"If-None-Match": etag}).status_code == 304
    assert owner.get("/team.js", headers={"If-None-Match": "W/" + etag}).status_code == 304
    assert owner.get("/mode.json").headers["cache-control"] == "no-store"
    assert owner.get("/").headers["cache-control"] == "no-store"
    assert owner.post("/api/team", json={"action": "me"}).headers["cache-control"] == "no-store"
    style = owner.get("/database.css")
    rev = style.headers["etag"].strip('"')
    assert len(rev) == 24 and f'href="/database.css?v={rev}"' in owner.get("/").text
    versioned = owner.get("/database.css?v=" + rev)
    assert versioned.status_code == 200 and versioned.content == style.content
    assert owner.post("/api/team", json={"action": "sync"}).headers["x-boundless-db-css"] == rev


def test_opening_excerpt_is_private_projected_bounded_and_revocable(server):
    from conftest import connect

    app, owner, _ = server
    state = post(owner, "sync")
    page = make_page("Opening title")
    pid = page["id"]
    page["blocks"] = [
        {"id": uid(), "type": "text", "html": "<strong>Sample</strong> " + "x" * 220}
        for _ in range(8)
    ]
    commit(owner, state, {pid: page})

    def opening(client, start=pid, path=""):
        res = client.get(path + "/mode.json", headers={"X-Boundless-Open": start})
        assert res.status_code == 200 and res.headers["cache-control"] == "no-store"
        return res.json().get("opening")

    assert "opening" not in owner.get("/mode.json").json()
    assert opening(owner, "~home")["id"] == state["doc"]["home"]
    assert opening(owner, "missing") is None
    view = opening(owner)
    assert set(view) == {"title", "lines", "icon", "id", "full"}
    assert view["id"] == pid and view["title"] == "Opening title"
    assert len(view["lines"]) == 6
    assert all(kind == "text" and len(line) == 180 and line.startswith("Sample ") for kind, line in view["lines"])
    with connect(app) as anonymous:
        assert opening(anonymous) is None
    member = add(app, owner, "reader")
    try:
        tag = post(member, "sync")["user"]["id"]
        assert opening(member) is None
        post(owner, "grant", page=pid, target=tag, role=1)
        assert opening(member) == view
        post(owner, "grant", page=pid, target=tag, role=0)
        assert opening(member) is None
    finally:
        member.close()
    visitor, path, _ = public(app, owner, pid)
    try:
        assert opening(visitor, pid, path) is None
    finally:
        visitor.close()
    latest = post(owner, "sync")
    page = latest["doc"]["pages"][pid]
    page["trash"] = 123
    commit(owner, latest, {pid: page})
    assert opening(owner) is None

def test_team_route_serves_all_declared_chunks_and_only_public_assets(server):
    import json
    import re
    from pathlib import Path

    _, owner, _ = server
    folder = Path(__file__).resolve().parents[2] / "team" / "static"
    manifest = json.loads((folder / "chunks.json").read_bytes())
    shell = owner.get("/").text
    assert manifest["preload"] and manifest["files"]
    for name in manifest["preload"]:
        assert f'rel="modulepreload" href="/{name}"' in shell
    for name in manifest["files"]:
        assert re.fullmatch(r"bl-[A-Z0-9]{8}\.js", name)
        part = owner.get("/" + name)
        assert part.status_code == 200
        assert "javascript" in part.headers["content-type"]
        assert "immutable" in part.headers["cache-control"]
        assert part.content == (folder / name).read_bytes()
    for name in ["chunks.json", "team.js.map", "bl-INVALID0.js", "untracked.js"]:
        assert owner.get("/" + name).status_code == 404
