"""Stage 2 Parity Suite: Public Sharing, Realtime /live WebSocket, API Tokens & Remote MCP/OAuth."""

from __future__ import annotations

import asyncio
import copy
import json
import time
from collections.abc import Callable
from typing import Any

from websockets.asyncio.client import connect as ws_connect
from websockets.exceptions import InvalidStatus

from .client import TeamClient, make_block, make_page


def run_stage2(
    base_url: str,
    ctx: dict[str, Any],
    record: Callable[[str, str, Callable[[], dict[str, Any] | None]], None],
) -> None:
    owner: TeamClient = ctx["owner"]
    member: TeamClient = ctx["member"]

    # S2-01: Public share isolation, anonymous edit/downgrade/revocation
    def s2_01():
        st = owner.sync()
        pub_p = make_page("Public Share Root", text="Public root text")
        secret_child = make_page("Secret Child", parent=pub_p["id"], text="Must never leak")
        pub_p["blocks"].append(make_block("page", "", page=secret_child["id"]))
        owner.commit(st, pages={pub_p["id"]: pub_p, secret_child["id"]: secret_child}, expected=200)

        # Publish with role=4 (editable) and children=False
        owner.team("link", expected=200, page=pub_p["id"], role=4, children=False)
        _, sinfo = owner.team("sharing", expected=200, page=pub_p["id"])
        pub_code = (sinfo.get("public") or {}).get("code")
        assert pub_code, f"Missing public share code in sharing response: {sinfo}"
        pub_prefix = f"/s/{pub_code}"

        anon = owner.clone_anonymous()
        try:
            r_home = anon.http.get(pub_prefix + "/")
            assert r_home.status_code == 200
            st_pub = anon.sync(prefix=pub_prefix)
            assert st_pub.get("public") is True
            assert pub_p["id"] in st_pub["doc"]["pages"]
            assert secret_child["id"] not in json.dumps(st_pub)

            # Anonymous edits block 0 -> secret child reference must survive intact!
            pmut = copy.deepcopy(st_pub["doc"]["pages"][pub_p["id"]])
            pmut["blocks"][0]["html"] = "Public edited text"
            anon.commit(st_pub, pages={pub_p["id"]: pmut}, prefix=pub_prefix, expected=200)
            after_owner = owner.sync()["doc"]["pages"][pub_p["id"]]
            assert after_owner["blocks"][0]["html"] == "Public edited text"
            assert any(b.get("page") == secret_child["id"] for b in after_owner["blocks"])

            # Anonymous blocked from private actions & root /api/team
            anon.team("history", prefix=pub_prefix, expected=403, page=pub_p["id"])
            anon.team("api-create", prefix=pub_prefix, expected=403, name="nope")
            anon.team("sync", expected=401)

            # Downgrade link to read-only (role=1) -> commit rejected 403
            owner.team("link", expected=200, page=pub_p["id"], role=1, children=False)
            pmut["title"] = "blocked"
            anon.commit(st_pub, pages={pub_p["id"]: pmut}, prefix=pub_prefix, expected=403)

            # Revoke link (role=0) -> 410 Gone on both sync and page shell
            owner.team("link", expected=200, page=pub_p["id"], role=0)
            anon.team("sync", prefix=pub_prefix, expected=410)
            assert anon.http.get(pub_prefix + "/").status_code == 410
        finally:
            anon.close()
        return {"isolation_and_revocation": "passed"}

    record("S2-01", "Public share isolation, anonymous edit preservation & revocation", s2_01)

    # S2-02: Realtime /live WebSocket presence & invalidation broadcast
    def s2_02():
        shared_pid = ctx["shared_pid"]
        st_o = owner.sync()
        st_m = member.sync()
        oid = st_o["user"]["id"]
        mid = st_m["user"]["id"]

        async def _run_ws():
            ws_url = owner.ws_url()
            async with (
                ws_connect(
                    ws_url,
                    origin=owner.origin,
                    additional_headers={"Cookie": owner.cookie_header()},
                    proxy=None,
                ) as ws_o,
                ws_connect(
                    ws_url,
                    origin=member.origin,
                    additional_headers={"Cookie": member.cookie_header()},
                    proxy=None,
                ) as ws_m,
            ):
                await ws_o.send(json.dumps({"user": oid, "page": shared_pid}))
                await ws_m.send(json.dumps({"user": mid, "page": shared_pid}))

                # Wait for presence showing both users on shared_pid
                saw_peer = False
                deadline = asyncio.get_running_loop().time() + 4.0
                while asyncio.get_running_loop().time() < deadline:
                    raw = await asyncio.wait_for(ws_o.recv(), timeout=2.0)
                    pkt = json.loads(raw)
                    ids_seen = {p["id"] for p in pkt.get("presence", [])}
                    if oid in ids_seen and mid in ids_seen:
                        saw_peer = True
                        break
                assert saw_peer, "Owner did not receive Member presence on /live"

                # Owner commits edit -> Member WS must receive 'sync' invalidation event!
                p_edit = copy.deepcopy(st_o["doc"]["pages"][shared_pid])
                p_edit["blocks"][0]["html"] = "WS broadcast trigger"
                owner.commit(st_o, pages={shared_pid: p_edit}, expected=200)

                saw_sync = False
                deadline = asyncio.get_running_loop().time() + 4.0
                while asyncio.get_running_loop().time() < deadline:
                    raw = await asyncio.wait_for(ws_m.recv(), timeout=2.0)
                    pkt = json.loads(raw)
                    if "sync" in pkt.get("events", []):
                        saw_sync = True
                        break
                assert saw_sync, "Member did not receive 'sync' event after Owner commit"

            # Cross-origin WS must be rejected
            try:
                async with ws_connect(
                    ws_url,
                    origin="https://evil.example",
                    additional_headers={"Cookie": owner.cookie_header()},
                    proxy=None,
                ):
                    raise AssertionError("Cross-origin WebSocket was accepted")
            except InvalidStatus as error:
                assert error.response.status_code == 403, "Expected explicit Origin rejection"
            return {"presence_ok": True, "sync_event_ok": True, "cross_origin_rejected": True}

        return asyncio.run(_run_ws())

    record("S2-02", "Realtime /live WebSocket presence, sync invalidation & origin guard", s2_02)

    # S2-03: Personal API Tokens & /api/v1/tools (read-only vs write + revocation)
    def s2_03():
        # Create read-only token
        _, ro = owner.team("api-create", expected=200, name="parity-ro", write=False)
        ro_tok = ro["token"]
        ro_id = next(k["id"] for k in ro["keys"] if k["name"] == "parity-ro")

        r_tools = owner.http.get(
            "/api/v1/tools", headers={"Authorization": f"Bearer {ro_tok}", "X-Boundless": "1"}
        )
        assert r_tools.status_code == 200
        tool_names = [t["name"] for t in r_tools.json().get("tools", [])]
        assert "list_pages" in tool_names

        r_list = owner.http.post(
            "/api/v1/tools/list_pages",
            json={},
            headers={"Authorization": f"Bearer {ro_tok}", "X-Boundless": "1"},
        )
        assert r_list.status_code == 200
        lbody = r_list.json()
        listed = lbody.get("results") or []
        assert len(listed) >= 1 and lbody.get("total", 0) >= 1, f"list_pages returned empty: {lbody}"

        # Read-only token cannot create a page
        r_deny = owner.http.post(
            "/api/v1/tools/create_page",
            json={"title": "Should Fail"},
            headers={"Authorization": f"Bearer {ro_tok}", "X-Boundless": "1"},
        )
        assert r_deny.status_code in (403, 400)

        # Write token creates a page -> visible in owner sync
        _, rw = owner.team("api-create", expected=200, name="parity-rw", write=True)
        rw_tok = rw["token"]
        rw_id = next(k["id"] for k in rw["keys"] if k["name"] == "parity-rw")

        r_create = owner.http.post(
            "/api/v1/tools/create_page",
            json={"title": "Created Via API Tool"},
            headers={"Authorization": f"Bearer {rw_tok}", "X-Boundless": "1"},
        )
        assert r_create.status_code == 200
        created_pid = r_create.json().get("id") or r_create.json().get("page", {}).get("id")
        assert created_pid and created_pid in owner.sync()["doc"]["pages"]

        # Revoke both tokens -> immediate 401
        owner.team("api-delete", expected=200, id=ro_id)
        owner.team("api-delete", expected=200, id=rw_id)
        r_revoked = owner.http.get(
            "/api/v1/tools", headers={"Authorization": f"Bearer {rw_tok}", "X-Boundless": "1"}
        )
        assert r_revoked.status_code == 401
        return {"tool_count": len(tool_names), "created_via_tool": created_pid}

    record("S2-03", "API Tokens (RO vs RW), /api/v1/tools execution & immediate revocation", s2_03)

    # S2-04: Remote MCP & OAuth 2.1 discovery / 401 challenge (optional if remote_mcp disabled on loopback)
    def s2_04():
        r_meta = owner.http.get("/.well-known/oauth-protected-resource/mcp")
        if r_meta.status_code == 404:
            return {"skipped": True, "reason": "remote_mcp disabled on HTTP loopback (requires HTTPS origin)"}
        assert r_meta.status_code == 200
        meta = r_meta.json()
        assert "resource" in meta and "authorization_servers" in meta
        r_unauth = owner.http.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}},
        )
        assert r_unauth.status_code == 401
        assert "oauth-protected-resource/mcp" in r_unauth.headers.get("www-authenticate", "")
        assert meta["resource"] == base_url + "/mcp"
        return {"remote_mcp_enabled": True, "challenge": r_unauth.status_code}

    record("S2-04", "Remote MCP & OAuth 2.1 metadata / Bearer 401 challenge", s2_04)

    # S2-05: Collaboration Social Suite (comments, @mention inbox, edit suggestion review, reactions, reminders, notify-prefs, activity)
    def s2_05():
        owner = ctx["owner"]
        member = ctx["member"]
        st_o = owner.sync()
        soc_p = make_page(
            "Social Review Page", blocks=[make_block("text", "Original target sentence for review.")]
        )
        bid = soc_p["blocks"][0]["id"]
        owner.commit(st_o, pages={soc_p["id"]: soc_p}, expected=200)
        owner.team("grant", expected=200, page=soc_p["id"], target=member.actor_id, role=4)

        # Member posts a comment with @mention + block quote + edit suggestion replacement
        _, me_o = owner.team("me", expected=200)
        owner_name = me_o["user"]["name"]
        _, c_res = member.team(
            "comment",
            expected=200,
            page=soc_p["id"],
            block=bid,
            quote="Original target",
            offset=0,
            replacement="Polished target",
            body=f"@{owner_name} please check this wording",
        )
        cid = c_res["id"]
        assert cid

        # Owner receives @mention notification in feed/inbox & sees pending suggestion in discussion
        _, feed_o = owner.team("feed", expected=200)
        assert any(item.get("kind") == "mention" and item.get("cid") == cid for item in feed_o["inbox"]), (
            f"expected mention notification in owner inbox: {feed_o['inbox']}"
        )
        _, disc = owner.team("discussion", expected=200, page=soc_p["id"])
        item = next(x for x in disc["items"] if x["id"] == cid)
        assert item["proposal"]["status"] == "pending"

        # Owner reacts, replies, and accepts edit suggestion -> updates page block HTML!
        owner.team("reaction", expected=200, page=soc_p["id"], id=cid, emoji="👍")
        _, reply_res = owner.team("comment", expected=200, page=soc_p["id"], parent=cid, body="Looks great!")
        assert reply_res["id"]
        owner.team("review", expected=200, page=soc_p["id"], id=cid, accept=True)

        st_after = owner.sync()
        updated_html = st_after["doc"]["pages"][soc_p["id"]]["blocks"][0]["html"]
        assert "Polished target" in updated_html, (
            f"expected accepted replacement in block HTML, got {updated_html!r}"
        )
        _, disc2 = owner.team("discussion", expected=200, page=soc_p["id"])
        item2 = next(x for x in disc2["items"] if x["id"] == cid)
        # Replacing the quoted range detaches the anchor. Do not expose stale text.
        assert item2["resolved"] and item2["proposal"] is None and item2["offset"] is None
        assert item2["quote"] != "Original target"
        _, decisions = member.team("feed", expected=200)
        assert any(item.get("kind") == "accepted" and item.get("cid") == cid for item in decisions["inbox"])

        # Reminder + notify-prefs + admin activity log
        due_ms = int(time.time() * 1000) + 3_600_000
        owner.team("reminder", expected=200, page=soc_p["id"], due=due_ms, text="Follow up milestone")
        _, feed2 = owner.team("feed", expected=200)
        assert any(
            u.get("pid") == soc_p["id"] and "Follow up" in (u.get("msg") or "") for u in feed2["upcoming"]
        )

        owner.team("notify-prefs", expected=200, prefs={"mentions": True, "comments": False})
        _, me_o2 = owner.team("me", expected=200)
        assert me_o2["notifyPrefs"]["comments"] is False

        _, act = owner.team("activity", expected=200)
        assert isinstance(act.get("entries"), list) and len(act["entries"]) > 0
        # Non-admin member cannot read admin activity log
        member.team("activity", expected=403)
        return {"comment_id": cid, "suggestion_accepted": True, "reminder_and_audit_ok": True}

    record("S2-05", "Social suite: @mentions, suggestion review, reactions, reminders & audit log", s2_05)
