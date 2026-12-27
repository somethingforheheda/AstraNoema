"""Shared history, account transport and read-only request contracts."""

from __future__ import annotations

import contextlib
import copy
import time
from urllib.parse import parse_qs, urlsplit

from conftest import ORIGIN, PW, add, commit, connect, post, public
from starlette.testclient import TestClient
from test_oauth import authorize, exchange, register

import notebook_api as api
from team import http as team_http

BROWSER_HEADERS = {"Origin": ORIGIN, "X-Boundless": "1"}


def _drain_sentinel_no_sync(ws, *, user_id, page_id, block_id, step):
    """Send a presence cursor update and assert no 'sync' event was emitted before or with it."""
    time.sleep(0.12)
    ws.send_json({"page": page_id, "user": user_id, "block": block_id, "start": step, "end": step + 1})
    packet = ws.receive_json()
    events = set(packet.get("events", []))
    assert "sync" not in events, f"Unexpected sync broadcast: {packet}"
    assert "presence" in events, f"Expected sentinel presence packet, got: {packet}"


def _wait_sync(ws):
    """Receive packets until a 'sync' event arrives."""
    for _ in range(4):
        packet = ws.receive_json()
        if "sync" in packet.get("events", []):
            return packet
    raise AssertionError("Did not receive expected WebSocket sync broadcast")


def _oauth_token(client, grant):
    """Run PKCE OAuth authorization using browser session on `client` and return an access token."""
    cid = register(client)
    key = authorize(client, cid)
    redirect = client.post(
        "/api/team",
        json={"action": "oauth-decide", "id": key, "allow": True, "grant": grant},
        headers=BROWSER_HEADERS,
    )
    assert redirect.status_code == 200, redirect.text
    code = parse_qs(urlsplit(redirect.json()["redirect"]).query)["code"][0]
    token_data = exchange(client, cid, code)
    return token_data["access_token"]


def test_history_block_initial_edited_over_24_and_deleted(server):
    """history(block=...) must return None for untouched initial blocks even past 24 revisions."""
    app, owner, _ = server
    peer = add(app, owner, "histpeer")
    peer_id = post(peer, "me")["user"]["id"]
    peer_name = post(peer, "me")["user"]["name"]
    owner_name = post(owner, "me")["user"]["name"]

    state = post(owner, "sync")
    root = state["doc"]["home"]
    b_untouched = api.make_block("text", "Initial untouched block")
    b_edited = api.make_block("text", "Initial editable block")
    page = api.make_page("History Page", root)
    page["blocks"] = [b_untouched, b_edited]
    pid = page["id"]
    state = commit(owner, state, {pid: page})

    # Grant peer FULL access so peer can also edit and trigger multi-author attribution.
    post(owner, "grant", page=pid, target=peer_id, role=4)

    # 1. Initial untouched blocks have no observed change boundary -> edit must be None.
    assert post(owner, "history", page=pid, block=b_untouched["id"])["edit"] is None
    assert post(owner, "history", page=pid, block=b_edited["id"])["edit"] is None
    # Invalid block identifier -> 422.
    post(owner, "history", 422, page=pid, block="bad id!")

    # 2. Peer edits b_edited; owner later edits only page title.
    peer_state = post(peer, "sync")
    peer_page = copy.deepcopy(peer_state["doc"]["pages"][pid])
    peer_page["blocks"][1]["html"] = "Edited by peer v1"
    peer_state = commit(peer, peer_state, {pid: peer_page})
    peer_latest = post(owner, "history", page=pid, latest=True)["history"][0]
    rev_after_peer = peer_state["versions"]["pages"][pid]

    state = post(owner, "sync")
    owner_page = copy.deepcopy(state["doc"]["pages"][pid])
    owner_page["title"] = "Title Touch 1"
    state = commit(owner, state, {pid: owner_page})

    assert post(owner, "history", page=pid, block=b_untouched["id"])["edit"] is None
    assert post(owner, "history", page=pid, block=b_edited["id"])["edit"] == {
        "name": peer_name,
        "stamp": peer_latest["stamp"],
        "pageRev": state["versions"]["pages"][pid],
    }

    # 3. Owner adds a new block, then makes unrelated title changes -> attributed to addition rev.
    b_added = api.make_block("text", "Added later")
    owner_page = copy.deepcopy(state["doc"]["pages"][pid])
    owner_page["blocks"].append(b_added)
    state = commit(owner, state, {pid: owner_page})
    added_latest = post(owner, "history", page=pid, latest=True)["history"][0]

    owner_page = copy.deepcopy(state["doc"]["pages"][pid])
    owner_page["title"] = "Title Touch 2"
    state = commit(owner, state, {pid: owner_page})
    assert post(owner, "history", page=pid, block=b_added["id"])["edit"] == {
        "name": owner_name,
        "stamp": added_latest["stamp"],
        "pageRev": state["versions"]["pages"][pid],
    }

    # 4. Push > 24 revisions without ever touching b_untouched (alternating authors on b_edited/title).
    last_b_edited_meta = None
    for idx in range(26):
        actor = peer if idx % 2 == 0 else owner
        cur = post(actor, "sync")
        pg = copy.deepcopy(cur["doc"]["pages"][pid])
        if idx < 22:
            pg["blocks"][1]["html"] = f"Iter {idx}"
            cur = commit(actor, cur, {pid: pg})
            last_b_edited_meta = post(owner, "history", page=pid, latest=True)["history"][0]
        else:
            pg["title"] = f"Later Title {idx}"
            cur = commit(actor, cur, {pid: pg})
        state = cur

    hist_rows = post(owner, "history", page=pid)["history"]
    assert len(hist_rows) >= 28

    # Untouched block must STILL be None (must NOT misattribute the 24th scanned unrelated revision).
    assert post(owner, "history", page=pid, block=b_untouched["id"])["edit"] is None
    # Edited block within the 24-revision window keeps exact author/stamp + latest pageRev.
    assert last_b_edited_meta is not None
    assert post(owner, "history", page=pid, block=b_edited["id"])["edit"] == {
        "name": last_b_edited_meta["name"],
        "stamp": last_b_edited_meta["stamp"],
        "pageRev": state["versions"]["pages"][pid],
    }

    # 5. Delete b_added -> history(block=b_added) returns None.
    state = post(owner, "sync")
    pg = copy.deepcopy(state["doc"]["pages"][pid])
    pg["blocks"] = [b for b in pg["blocks"] if b["id"] != b_added["id"]]
    state = commit(owner, state, {pid: pg})
    assert post(owner, "history", page=pid, block=b_added["id"])["edit"] is None

    # 6. Fetching historical snapshot by rev still matches expected version content.
    snap = post(owner, "history", page=pid, rev=rev_after_peer)["history"]
    assert snap["blocks"][0]["html"] == "Initial untouched block"
    assert snap["blocks"][1]["html"] == "Edited by peer v1"


def test_browser_only_ai_entries_reject_authorization_consistently(server):
    """/api/ai, /api/extract, /api/transcribe reject any Authorization header with 403."""
    app, owner, _ = server
    state = post(owner, "sync")
    home_id = state["doc"]["home"]
    pat = post(owner, "api-create", name="d08-pat", write=True)["token"]
    oauth_tok = _oauth_token(owner, {"rights": ["read"], "pages": [home_id]})

    ws_created = post(owner, "workspace-create", name="Subspace", icon="🧪")
    ws_prefix = f"/w/{ws_created['id']}"
    guest, pub_path, _ = public(app, owner, home_id)

    raw = TestClient(app)
    try:
        # 1. /api/ai and /w/{ws}/api/ai reject invalid Bearer, valid PAT, valid OAuth with 403
        #    both with and without Origin.
        for prefix in ("", ws_prefix):
            path = prefix + "/api/ai"
            assert (
                raw.post(
                    path,
                    json={"action": "settings"},
                    headers={"Authorization": "Bearer invalid-token", "X-Boundless": "1"},
                ).status_code
                == 403
            )
            assert (
                raw.post(
                    path,
                    json={"action": "settings"},
                    headers={
                        "Origin": ORIGIN,
                        "Authorization": "Bearer invalid-token",
                        "X-Boundless": "1",
                    },
                ).status_code
                == 403
            )
            assert (
                raw.post(
                    path,
                    json={"action": "settings"},
                    headers={"Authorization": "Bearer " + pat, "X-Boundless": "1"},
                ).status_code
                == 403
            )
            assert (
                raw.post(
                    path,
                    json={"action": "settings"},
                    headers={
                        "Origin": ORIGIN,
                        "Authorization": "Bearer " + pat,
                        "X-Boundless": "1",
                    },
                ).status_code
                == 403
            )
            assert (
                raw.post(
                    path,
                    json={"action": "settings"},
                    headers={"Authorization": "Bearer " + oauth_tok, "X-Boundless": "1"},
                ).status_code
                == 403
            )
            # Logged-in browser sending an empty Authorization header is also rejected 403.
            assert (
                owner.post(
                    path,
                    json={"action": "settings"},
                    headers={"Authorization": ""},
                ).status_code
                == 403
            )
            # Anonymous same-origin without Authorization reaches session check -> 401.
            assert (
                raw.post(
                    path,
                    json={"action": "settings"},
                    headers=BROWSER_HEADERS,
                ).status_code
                == 401
            )
            # Logged-in browser without Origin -> 403.
            cookie_header = owner.build_request("POST", path).headers.get("cookie", "")
            assert (
                raw.post(
                    path,
                    json={"action": "settings"},
                    headers={"Cookie": cookie_header, "X-Boundless": "1"},
                ).status_code
                == 403
            )
            # Normal browser session succeeds with 200.
            ok = owner.post(path, json={"action": "settings"})
            assert ok.status_code == 200, (path, ok.status_code, ok.text)

        # 2. /api/extract and /api/transcribe follow the exact same browser-only rule (403).
        for endpoint, extra in (
            ("/api/extract", {"X-Document-Type": "pdf"}),
            ("/api/transcribe", {"Content-Type": "audio/webm"}),
            (ws_prefix + "/api/extract", {"X-Document-Type": "pdf"}),
            (ws_prefix + "/api/transcribe", {"Content-Type": "audio/webm"}),
        ):
            assert (
                raw.post(
                    endpoint,
                    content=b"demo",
                    headers={"Authorization": "Bearer invalid-token", "X-Boundless": "1", **extra},
                ).status_code
                == 403
            )
            assert (
                raw.post(
                    endpoint,
                    content=b"demo",
                    headers={
                        "Origin": ORIGIN,
                        "Authorization": "Bearer " + pat,
                        "X-Boundless": "1",
                        **extra,
                    },
                ).status_code
                == 403
            )

        # 3. Public share link /s/{link}/api/ai still returns 404, and GET /api/ai returns 405.
        assert guest.post(pub_path + "/api/ai", json={"action": "settings"}).status_code == 404
        assert owner.get("/api/ai").status_code == 405

        # 4. Non-regression: PAT /api/v1/*, OAuth /mcp, and /api/team status codes stay intact.
        assert (
            raw.get(
                "/api/v1/tools",
                headers={"Authorization": "Bearer " + pat, "X-Boundless": "1"},
            ).status_code
            == 200
        )
        assert (
            raw.post(
                "/api/v1/tools/workspace_info",
                json={},
                headers={"Authorization": "Bearer " + pat, "X-Boundless": "1"},
            ).status_code
            == 200
        )
        mcp_res = raw.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}},
            headers={
                "Authorization": "Bearer " + oauth_tok,
                "MCP-Protocol-Version": "2025-11-25",
            },
        )
        assert mcp_res.status_code == 200 and "tools" in mcp_res.json()["result"]

        # /api/team keeps identical Rust/Python semantics: invalid Bearer -> 401, valid PAT -> 403.
        assert (
            raw.post(
                "/api/team",
                json={"action": "me"},
                headers={"Authorization": "Bearer invalid-token", "X-Boundless": "1"},
            ).status_code
            == 401
        )
        assert (
            raw.post(
                "/api/team",
                json={"action": "me"},
                headers={"Authorization": "Bearer " + pat, "X-Boundless": "1"},
            ).status_code
            == 403
        )
    finally:
        raw.close()
        guest.close()


def test_mcp_dry_run_never_broadcasts_ws_sync_while_real_write_does(server):
    """MCP dry_run=True (and reads/errors) must NOT broadcast WS sync; real writes must."""
    app, owner, _ = server
    state = post(owner, "sync")
    root = state["doc"]["home"]
    chosen = api.make_page("Target Page", root, markdown="Base text")
    hidden = api.make_page("Hidden Page", root, markdown="Hidden text")
    state = commit(owner, state, {chosen["id"]: chosen, hidden["id"]: hidden})
    pid = chosen["id"]
    bid = chosen["blocks"][0]["id"]
    uid = post(owner, "me")["user"]["id"]

    # Use a single TestClient without default Origin so WS and /mcp + /api/v1 calls share one event loop.
    with TestClient(app) as client:
        login = client.post(
            "/api/team",
            json={"action": "login", "username": "owner", "password": PW},
            headers=BROWSER_HEADERS,
        )
        assert login.status_code == 200
        pat = client.post(
            "/api/team",
            json={"action": "api-create", "name": "d09-pat", "write": True},
            headers=BROWSER_HEADERS,
        ).json()["token"]
        oauth_tok = _oauth_token(
            client,
            {
                "rights": ["read", "create", "update"],
                "pages": [pid],
                "approval": "review",
            },
        )

        def call_mcp(name, arguments, *, req_id):
            res = client.post(
                "/mcp",
                json={
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "method": "tools/call",
                    "params": {"name": name, "arguments": arguments},
                },
                headers={
                    "Authorization": "Bearer " + oauth_tok,
                    "MCP-Protocol-Version": "2025-11-25",
                },
            )
            assert res.status_code == 200, res.text
            return res.json()["result"]

        with client.websocket_connect("/live", headers={"origin": ORIGIN}) as ws:
            ws.send_json({"page": pid, "user": uid, "block": bid, "start": 0, "end": 1})
            init_pkt = ws.receive_json()
            assert "presence" in init_pkt.get("events", [])

            # 1. Remote MCP dry_run=True -> succeeds, no DB write, ZERO WS sync broadcast.
            dry = call_mcp(
                "append_markdown",
                {"page_id": pid, "markdown": "Dry run line", "dry_run": True},
                req_id="dry-1",
            )
            assert dry["isError"] is False and dry["structuredContent"]["dry_run"] is True
            _drain_sentinel_no_sync(ws, user_id=uid, page_id=pid, block_id=bid, step=1)
            assert "Dry run line" not in str(post(owner, "sync")["doc"]["pages"][pid])

            # 2. Remote MCP read tool -> ZERO WS sync broadcast.
            rd = call_mcp("get_page", {"page_id": pid}, req_id="read-1")
            assert rd["isError"] is False
            _drain_sentinel_no_sync(ws, user_id=uid, page_id=pid, block_id=bid, step=2)

            # 3. Remote MCP failed write (isError=True) -> ZERO WS sync broadcast.
            failed = call_mcp(
                "append_markdown",
                {"page_id": hidden["id"], "markdown": "Unauthorized line"},
                req_id="err-1",
            )
            assert failed["isError"] is True
            _drain_sentinel_no_sync(ws, user_id=uid, page_id=pid, block_id=bid, step=3)

            # 4. PAT /api/v1/tools/* dry_run=True -> succeeds, no DB write, ZERO WS sync broadcast.
            pages_before = len(post(owner, "sync")["doc"]["pages"])
            pat_dry = client.post(
                "/api/v1/tools/create_page",
                json={"title": "PAT Dry Run Page", "dry_run": True},
                headers={"Authorization": "Bearer " + pat, "X-Boundless": "1"},
            )
            assert pat_dry.status_code == 200 and pat_dry.json()["dry_run"] is True
            _drain_sentinel_no_sync(ws, user_id=uid, page_id=pid, block_id=bid, step=4)
            assert len(post(owner, "sync")["doc"]["pages"]) == pages_before

            # 5. Remote MCP real write -> commits and DOES broadcast WS sync.
            applied = call_mcp(
                "append_markdown",
                {"page_id": pid, "markdown": "Real persisted line"},
                req_id="write-1",
            )
            assert applied["isError"] is False and not applied["structuredContent"].get("dry_run")
            _wait_sync(ws)
            assert "Real persisted line" in str(post(owner, "sync")["doc"]["pages"][pid])

            # 6. PAT /api/v1/tools/* real write -> commits and DOES broadcast WS sync.
            pat_real = client.post(
                "/api/v1/tools/create_page",
                json={"title": "PAT Real Page"},
                headers={"Authorization": "Bearer " + pat, "X-Boundless": "1"},
            )
            assert pat_real.status_code == 200 and not pat_real.json().get("dry_run")
            _wait_sync(ws)
            assert len(post(owner, "sync")["doc"]["pages"]) == pages_before + 1

            # 7. approval="ask": dry_run=True emits ZERO WS sync; real pending proposal emits sync
            #    (matching Rust mcp.rs:360-366 so browser Settings -> MCP updates live).
            ask_tok = _oauth_token(
                client,
                {
                    "rights": ["read", "update"],
                    "pages": [pid],
                    "approval": "ask",
                },
            )
            # Clear the sync signal generated by oauth-decide creating the new connection.
            _wait_sync(ws)
            ask_dry = client.post(
                "/mcp",
                json={
                    "jsonrpc": "2.0",
                    "id": "ask-dry-1",
                    "method": "tools/call",
                    "params": {
                        "name": "append_markdown",
                        "arguments": {"page_id": pid, "markdown": "Ask dry line", "dry_run": True},
                    },
                },
                headers={
                    "Authorization": "Bearer " + ask_tok,
                    "MCP-Protocol-Version": "2025-11-25",
                },
            )
            assert ask_dry.status_code == 200
            ask_dry_res = ask_dry.json()["result"]
            assert ask_dry_res["isError"] is False
            assert ask_dry_res["structuredContent"]["dry_run"] is True
            assert ask_dry_res["structuredContent"]["requiresApproval"] is True
            _drain_sentinel_no_sync(ws, user_id=uid, page_id=pid, block_id=bid, step=5)

            ask_pending = client.post(
                "/mcp",
                json={
                    "jsonrpc": "2.0",
                    "id": "ask-pending-1",
                    "method": "tools/call",
                    "params": {
                        "name": "append_markdown",
                        "arguments": {"page_id": pid, "markdown": "Ask pending line"},
                    },
                },
                headers={
                    "Authorization": "Bearer " + ask_tok,
                    "MCP-Protocol-Version": "2025-11-25",
                },
            )
            assert ask_pending.status_code == 200
            ask_pending_res = ask_pending.json()["result"]
            assert ask_pending_res["isError"] is False
            assert ask_pending_res["structuredContent"]["pending"] is True
            _wait_sync(ws)
            assert "Ask pending line" not in str(post(owner, "sync")["doc"]["pages"][pid])


def test_readonly_mcp_oauth_actions_use_read_lane_and_no_write_tx(server):
    """oauth-info, mcp-options, mcp-connections are in READ, stay read-only, and skip write_lane."""
    assert {"oauth-info", "mcp-options", "mcp-connections"} <= team_http.READ

    app, owner, site = server
    state = post(owner, "sync")
    root = state["doc"]["home"]
    allowed = api.make_page("Allowed Page", root, markdown="Allowed")
    blocked = api.make_page("Blocked Page", root, markdown="Blocked")
    state = commit(owner, state, {allowed["id"]: allowed, blocked["id"]: blocked})
    post(owner, "ai-policy", page=blocked["id"], deny=True)

    # Set up one active OAuth connection and one pending OAuth consent request.
    cid = register(owner)
    granted_key = authorize(owner, cid)
    post(
        owner,
        "oauth-decide",
        id=granted_key,
        allow=True,
        grant={"rights": ["read"], "pages": [allowed["id"]]},
    )
    pending_key = authorize(owner, cid)

    probe = owner.post("/api/team", json={"action": "me"})
    assert probe.status_code == 200
    is_rust = probe.headers.get("x-boundless-engine") == "rust"

    rev_before = post(owner, "sync")["rev"]
    uid = probe.json()["user"]["id"]
    bid = allowed["blocks"][0]["id"]

    # Record DB transaction mode, write rate-limit bucket, and read/write lane usage on Python ASGI.
    db_writes = []
    lane_hits = []
    writes_bucket_before = 0
    orig_db = site.db
    orig_read_lanes = site.read_lanes
    orig_write_lane = site.write_lane

    class _TrackedLane:
        def __init__(self, inner, label):
            self._inner = inner
            self._label = label

        async def __aenter__(self):
            lane_hits.append(self._label)
            return await self._inner.__aenter__()

        async def __aexit__(self, *exc):
            return await self._inner.__aexit__(*exc)

    @contextlib.contextmanager
    def _tracked_db(write=False):
        db_writes.append(bool(write))
        with orig_db(write) as db:
            yield db

    if not is_rust:
        writes_bucket_before = sum(len(q) for k, q in site.limits.log.items() if k[0] == "writes")
        site.db = _tracked_db
        site.read_lanes = _TrackedLane(orig_read_lanes, "read")
        site.write_lane = _TrackedLane(orig_write_lane, "write")

    try:
        with owner.websocket_connect("/live", headers={"origin": ORIGIN}) as ws:
            ws.send_json({"page": allowed["id"], "user": uid, "block": bid, "start": 0, "end": 1})
            assert "presence" in ws.receive_json().get("events", [])
            db_writes.clear()
            lane_hits.clear()

            info = post(owner, "oauth-info", id=pending_key)
            assert info["name"] == "Codex" and info["scope"] == "mcp" and info["expires"] > 0

            opts = post(owner, "mcp-options")["items"]
            opt_ids = {item["id"] for item in opts}
            assert allowed["id"] in opt_ids and blocked["id"] not in opt_ids

            conns = post(owner, "mcp-connections")
            assert len(conns["connections"]) == 1
            assert conns["connections"][0]["name"] == "Codex"
            assert isinstance(conns["activity"], list) and isinstance(conns["legacy"], list)

            if not is_rust:
                assert db_writes and all(w is False for w in db_writes), db_writes
                assert lane_hits == ["read", "read", "read"], lane_hits
                writes_bucket_after = sum(len(q) for k, q in site.limits.log.items() if k[0] == "writes")
                assert writes_bucket_after == writes_bucket_before

            # None of the three pure-read actions may emit a WS sync broadcast.
            _drain_sentinel_no_sync(ws, user_id=uid, page_id=allowed["id"], block_id=bid, step=1)
    finally:
        if not is_rust:
            site.db = orig_db
            site.read_lanes = orig_read_lanes
            site.write_lane = orig_write_lane

    assert post(owner, "sync")["rev"] == rev_before
