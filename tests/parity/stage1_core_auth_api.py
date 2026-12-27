"""Stage 1 Parity Suite: Core Auth, Multi-User RBAC, Workspaces, CRUD, Merge & Resumable Uploads."""

from __future__ import annotations

import copy
import time
import uuid
from collections.abc import Callable
from typing import Any

from .client import TeamClient, make_block, make_page, uid

PW = uid(32)


def run_stage1(
    base_url: str, record: Callable[[str, str, Callable[[], dict[str, Any] | None]], None]
) -> dict[str, Any]:
    ctx: dict[str, Any] = {"owner": None, "member": None, "guest": None}
    owner = TeamClient(base_url)
    ctx["owner"] = owner

    # S1-01: Bootstrap & /mode.json contract
    def s1_01():
        r0 = owner.mode()
        assert r0.status_code == 200
        m0 = r0.json()
        assert m0.get("team") is True
        assert m0.get("ready") is False, "Run only against a fresh disposable workspace"
        owner.team("setup", expected=200, username="parity_owner", name="Owner One", password=PW)
        # Duplicate setup must always be rejected with 409
        owner.team("setup", expected=409, username="attacker", password=PW)
        r1 = owner.mode()
        assert r1.status_code == 200
        m1 = r1.json()
        assert m1.get("authenticated") is True and m1.get("team") is True
        assert m1.get("delta") is True and m1.get("partBytes") == 4 * 1024 * 1024
        assert m1.get("actor", {}).get("name") == "Owner One" and m1.get("actor", {}).get("kind") == "owner"
        owner.actor_id = m1["actor"]["id"]
        # Legacy single-owner /api/state endpoint must not be exposed on Team server
        assert owner.http.get("/api/state").status_code == 404
        return {"owner_id": owner.actor_id, "partBytes": m1["partBytes"]}

    record("S1-01", "Bootstrap, /mode.json contract & duplicate setup rejection", s1_01)

    # S1-02: Auth boundaries, CSRF/Origin checks, X-Actor check, Logout & Password session revocation
    def s1_02():
        anon = owner.clone_anonymous()
        try:
            anon.team("sync", expected=401)
            anon.team("login", expected=401, username="parity_owner", password=uid(24))
            # CSRF: missing X-Boundless header or cross-site Origin must be rejected
            owner.team("me", expected=403, x_boundless=False)
            owner.team("me", expected=403, origin="https://evil.example")
            # X-Actor mismatch must return 401
            owner.team("me", expected=401, actor="wrong_actor_id")
            # Separate login session -> logout immediately invalidates that session
            s2 = owner.clone_anonymous()
            try:
                s2.team("login", expected=200, username="parity_owner", password=PW)
                s2.team("me", expected=200)
                s2.team("logout", expected=200)
                s2.team("me", expected=401)
            finally:
                s2.close()
        finally:
            anon.close()
        return {"csrf_and_logout_enforced": True}

    record("S1-02", "Auth boundaries, CSRF/Origin, X-Actor mismatch & logout revocation", s1_02)

    # S1-03: Single-use invitations, RBAC matrix (member / guest / disable) & page isolation
    def s1_03():
        st_owner = owner.sync()
        home_pid = st_owner["doc"]["home"]
        assert home_pid and home_pid in st_owner["doc"]["pages"]
        ctx["home_pid"] = home_pid

        # Invite member (single-use)
        _, inv = owner.team("invite", expected=200, kind="member")
        code = inv["code"]
        member = owner.clone_anonymous()
        member.team(
            "join", expected=200, username="parity_member", name="Member Bob", password=PW, invite=code
        )
        # Reusing invite must fail 410
        other = owner.clone_anonymous()
        try:
            other.team("join", expected=410, username="parity_other", password=PW, invite=code)
        finally:
            other.close()

        st_mem = member.sync()
        ctx["member"] = member
        # Private page isolation: member must not see owner's home page
        assert home_pid not in st_mem["doc"]["pages"]
        member.team("history", expected=403, page=home_pid)
        member.team("invite", expected=403, kind="member")

        # Invite guest (comment-only role=2) to owner's home page
        _, ginv = owner.team("invite", expected=200, kind="guest", page=home_pid, role=2)
        guest = owner.clone_anonymous()
        guest.team(
            "join", expected=200, username="parity_guest", name="Guest Lin", password=PW, invite=ginv["code"]
        )
        st_guest = guest.sync()
        assert list(st_guest["doc"]["pages"].keys()) == [home_pid]
        assert st_guest["doc"]["pages"][home_pid].get("locked") is True
        # Guest cannot edit page or publish public link
        guest.team("link", expected=403, page=home_pid, role=4)
        p_mut = copy.deepcopy(st_guest["doc"]["pages"][home_pid])
        p_mut["title"] = "guest-unauthorized-write"
        guest.commit(st_guest, pages={home_pid: p_mut}, expected=403)
        # Guest CAN comment -> appears in owner feed
        guest.team("comment", expected=200, page=home_pid, body="Parity guest comment")
        _, feed = owner.team("feed", expected=200)
        assert any(item.get("msg") == "Parity guest comment" for item in feed.get("inbox", []))
        # Revoke guest access -> page disappears immediately & discussion returns 403
        owner.team("grant", expected=200, page=home_pid, target=st_guest["user"]["id"], role=0)
        st_guest2 = guest.sync()
        assert home_pid not in st_guest2["doc"]["pages"]
        guest.team("discussion", expected=403, page=home_pid)

        # Disable guest account -> active session revoked & login rejected
        owner.team("disable", expected=200, user=st_guest["user"]["id"], disabled=True)
        guest.team("sync", expected=401)
        guest.team("login", expected=401, username="parity_guest", password=PW)
        guest.close()
        return {"member_id": st_mem["user"]["id"], "rbac_checks": "passed"}

    record("S1-03", "Single-use invites, RBAC matrix (member/guest/revoke/disable)", s1_03)

    # S1-04: Multi-workspace creation, federated access & deletion
    def s1_04():
        ws_name = "Parity Secondary WS"
        _, created = owner.team("workspace-create", expected=200, name=ws_name, icon="🧪")
        wid = created.get("workspace", {}).get("id") or created.get("id")
        assert wid, f"workspace-create missing id: {created}"
        prefix = f"/w/{wid}"
        r_mode = owner.mode(prefix=prefix)
        assert r_mode.status_code == 200 and r_mode.json().get("authenticated") is True
        ws_snap = owner.sync(prefix=prefix)
        assert ws_snap["full"] is True and ws_snap["doc"]["home"] in ws_snap["doc"]["pages"]
        # Update name
        owner.team("workspace-update", prefix=prefix, expected=200, name="Parity Secondary Renamed")
        # Delete with exact confirmation name
        owner.team("workspace-delete", prefix=prefix, expected=200, confirm="Parity Secondary Renamed")
        assert owner.mode(prefix=prefix).status_code == 404
        return {"workspace_id": wid, "full": ws_snap["full"]}

    record("S1-04", "Multi-workspace create, federated /w/{ws} sync, update & delete", s1_04)

    # S1-05: Page CRUD, incremental delta sync (since + access), history & block last-edit
    def s1_05():
        st0 = owner.sync()
        new_p = make_page("Parity Delta Page", text="Initial paragraph")
        b0_id = new_p["blocks"][0]["id"]
        _, st1 = owner.commit(st0, pages={new_p["id"]: new_p}, expected=200, label="create-parity-page")
        assert st1["rev"] > st0["rev"]
        assert st1["full"] is False
        assert new_p["id"] in st1["doc"]["pages"]

        # Edit block 0 once so block_last_edit has a concrete delta revision to attribute
        p_mod = copy.deepcopy(st1["doc"]["pages"][new_p["id"]])
        p_mod["blocks"][0]["html"] = "Updated paragraph for block history"
        _, st2 = owner.commit(st1, pages={new_p["id"]: p_mod}, expected=200, label="edit-block-0")

        # Incremental sync with up-to-date rev + access must return full=False and ZERO pages!
        st_noop = owner.sync(since=st2["rev"], access=st2["access"])
        assert st_noop["full"] is False
        assert len(st_noop["doc"]["pages"]) == 0 and len(st_noop["doc"]["dbs"]) == 0

        # Incremental sync with stale access must force full=True
        st_full = owner.sync(since=st2["rev"], access=st2["access"] - 1)
        assert st_full["full"] is True and new_p["id"] in st_full["doc"]["pages"]

        # History & block last-edit
        _, hist = owner.team("history", expected=200, page=new_p["id"])
        assert len(hist.get("history", [])) >= 2
        _, bedit = owner.team("history", expected=200, page=new_p["id"], block=b0_id)
        assert (
            bedit.get("edit") is not None
            and bedit["edit"].get("name") == "Owner One"
            and bedit["edit"].get("stamp")
        )
        ctx["delta_pid"] = new_p["id"]
        return {
            "rev_after": st2["rev"],
            "noop_pages": len(st_noop["doc"]["pages"]),
            "incremental": not st_noop["full"],
            "stale_access_full": st_full["full"],
        }

    record("S1-05", "Page CRUD, incremental delta sync (since/access) & history/block-edit", s1_05)

    # S1-06: Concurrent block-level merge & idempotent duplicate request_id
    def s1_06():
        member: TeamClient = ctx["member"]
        st_o = owner.sync()
        shared_p = make_page("Concurrent Merge Doc")
        shared_p["blocks"] = [make_block("text", "Alpha"), make_block("text", "Beta")]
        _, st_o = owner.commit(st_o, pages={shared_p["id"]: shared_p}, expected=200)
        st_o = owner.sync()
        # Grant member edit (role=4)
        st_m_me = member.sync()
        owner.team("grant", expected=200, page=shared_p["id"], target=st_m_me["user"]["id"], role=4)
        st_o = owner.sync()
        st_m = member.sync()
        assert shared_p["id"] in st_m["doc"]["pages"]

        # Owner edits block 0, Member edits block 1 concurrently from the SAME base version!
        p_o = copy.deepcopy(st_o["doc"]["pages"][shared_p["id"]])
        p_o["blocks"][0]["html"] = "Alpha edited by Owner"
        req_id = uid(16)
        owner.commit(st_o, pages={shared_p["id"]: p_o}, expected=200, request_id=req_id)

        # Replaying exact same request_id must be idempotent (duplicate=True)
        _, dup = owner.commit(st_o, pages={shared_p["id"]: p_o}, expected=200, request_id=req_id)
        assert dup.get("duplicate") is True

        p_m = copy.deepcopy(st_m["doc"]["pages"][shared_p["id"]])
        p_m["blocks"][1]["html"] = "Beta edited by Member"
        member.commit(st_m, pages={shared_p["id"]: p_m}, expected=200)

        final_p = owner.sync()["doc"]["pages"][shared_p["id"]]
        htmls = [b["html"] for b in final_p["blocks"]]
        assert "Alpha edited by Owner" in htmls and "Beta edited by Member" in htmls, (
            f"Lost concurrent edit: {htmls}"
        )
        ctx["shared_pid"] = shared_p["id"]
        # Structural edits to the very same block must conflict, unlike
        # disjoint text changes that the CRDT can reconcile.
        mine = owner.sync()
        theirs = member.sync()
        left = copy.deepcopy(final_p)
        right = copy.deepcopy(final_p)
        left["blocks"][0]["type"] = "h1"
        right["blocks"][0]["type"] = "quote"
        owner.commit(mine, pages={shared_p["id"]: left})
        status, _ = member.commit(theirs, pages={shared_p["id"]: right}, expected=409)
        assert owner.sync()["doc"]["pages"][shared_p["id"]]["blocks"][0]["type"] == "h1"
        return {"merged_blocks": htmls, "duplicate": dup["duplicate"], "same_field_conflict": status}

    record("S1-06", "Disjoint concurrent block-level merge & idempotent request_id", s1_06)

    # S1-07: Direct upload + 4 MiB chunked resumable upload + Range 206 + access scoping
    def s1_07():
        member: TeamClient = ctx["member"]
        # Direct small upload + attach to private page -> owner downloads, member gets 404
        small_blob = b"Boundless parity direct upload payload 0123456789"
        code, up1 = owner.upload_direct(small_blob, mime="text/plain")
        assert code == 200 and up1.get("id")
        aid1 = up1["id"]

        st_o = owner.sync()
        priv_p = make_page("Asset Private Page")
        priv_p["blocks"].append(
            make_block(
                "file",
                "",
                media={"asset": aid1, "name": "note.txt", "mime": "text/plain", "size": len(small_blob)},
            )
        )
        owner.commit(st_o, pages={priv_p["id"]: priv_p}, expected=200)

        dl_ok = owner.download_asset(aid1)
        assert dl_ok.status_code == 200 and dl_ok.content == small_blob
        dl_range = owner.download_asset(aid1, byte_range="bytes=0-8")
        assert dl_range.status_code == 206 and dl_range.content == small_blob[:9]
        dl_denied = member.download_asset(aid1)
        assert dl_denied.status_code == 404

        # Multi-chunk (> 4 MiB) resumable upload
        part_bytes = 4 * 1024 * 1024
        big_blob = (b"BN-CHUNK-" * 600000)[: part_bytes + 65536]  # 4 MiB + 64 KiB
        up2 = owner.upload_chunked(big_blob, part_bytes=part_bytes, mime="application/octet-stream")
        aid2 = up2["id"]
        # Attach so download check passes and verify tail byte range
        st_o = owner.sync()
        p2 = copy.deepcopy(st_o["doc"]["pages"][priv_p["id"]])
        p2["blocks"].append(
            make_block(
                "file",
                "",
                media={
                    "asset": aid2,
                    "name": "big.bin",
                    "mime": "application/octet-stream",
                    "size": len(big_blob),
                },
            )
        )
        owner.commit(st_o, pages={priv_p["id"]: p2}, expected=200)
        tail = owner.download_asset(aid2, byte_range=f"bytes={len(big_blob) - 16}-{len(big_blob) - 1}")
        assert tail.status_code == 206 and tail.content == big_blob[-16:]
        return {"direct_asset": aid1, "chunked_asset": aid2, "chunked_bytes": len(big_blob)}

    record("S1-07", "Direct & 4 MiB chunked resumable upload, 206 Range & ACL scoping", s1_07)

    # S1-08: Database row-level & column-level RBAC (rules, onlyAssigned, readOnly, schemaLocked, auto-assign)
    def s1_08():
        owner = ctx["owner"]
        member = ctx["member"]
        st = owner.sync()
        db_id = "db_rbac_" + uuid.uuid4().hex[:8]
        host_p = make_page(
            "RBAC Database Host",
            blocks=[
                {
                    "id": "b_db_host",
                    "type": "database",
                    "db": db_id,
                    "views": [
                        {
                            "id": "v_tbl",
                            "name": "表格",
                            "layout": "table",
                            "hidden": [],
                            "filters": [],
                            "sorts": [],
                            "calc": {},
                            "widths": {},
                            "wrap": {},
                        }
                    ],
                }
            ],
        )
        row_m = make_page("Row Assigned To Member", parent=host_p["id"])
        row_m["db"] = db_id
        row_m["num"] = 1
        row_m["props"] = {"c_owner": [member.actor_id], "c_secret": "TOP_SECRET", "c_note": "initial"}
        row_o = make_page("Row Assigned To Owner", parent=host_p["id"])
        row_o["db"] = db_id
        row_o["num"] = 2
        row_o["props"] = {"c_owner": [owner.actor_id], "c_secret": "OWNER_SECRET", "c_note": "private"}
        db_obj = {
            "id": db_id,
            "page": host_p["id"],
            "title": "Tasks RBAC",
            "seq": 2,
            "columns": [
                {"id": "title", "name": "标题", "type": "title", "options": []},
                {"id": "c_owner", "name": "负责人", "type": "person", "options": []},
                {"id": "c_secret", "name": "保密字段", "type": "text", "options": []},
                {"id": "c_note", "name": "备注", "type": "text", "options": []},
            ],
            "order": [row_m["id"], row_o["id"]],
            "templates": [],
        }
        owner.commit(
            st,
            pages={host_p["id"]: host_p, row_m["id"]: row_m, row_o["id"]: row_o},
            dbs={db_id: db_obj},
            expected=200,
        )
        # Share host DB page to member at role=3 (CONTENT) and attach row/column rules
        owner.team("grant", expected=200, page=host_p["id"], target=member.actor_id, role=3)
        owner.team(
            "rules",
            expected=200,
            page=host_p["id"],
            db=db_id,
            rules={
                "person": "c_owner",
                "onlyAssigned": True,
                "assigned": 3,
                "columns": {"c_secret": {"default": 1, "grants": {}}},
            },
        )

        st_m = member.sync()
        assert host_p["id"] in st_m["doc"]["pages"]
        assert db_id in st_m["doc"]["dbs"]
        assert row_m["id"] in st_m["doc"]["pages"], "member must see own assigned row"
        assert row_o["id"] not in st_m["doc"]["pages"], "onlyAssigned must hide unassigned rows"
        assert st_m.get("schemaLocked", {}).get(db_id) is True
        ro_cols = set(st_m.get("readOnly", {}).get(db_id, []))
        assert "c_secret" in ro_cols and "c_owner" in ro_cols, f"expected readOnly cols, got {ro_cols}"

        # Member tampering a readOnly column must be hard-rejected with 403
        bad_row = copy.deepcopy(st_m["doc"]["pages"][row_m["id"]])
        bad_row["props"]["c_secret"] = "HACKED"
        member.commit(st_m, pages={row_m["id"]: bad_row}, expected=403)

        # Member editing an allowed column (c_note) succeeds (200) while c_secret remains intact
        mut_row = copy.deepcopy(st_m["doc"]["pages"][row_m["id"]])
        mut_row["props"]["c_note"] = "edited-by-member"
        member.commit(st_m, pages={row_m["id"]: mut_row}, expected=200)
        st_o_check = owner.sync()
        assert st_o_check["doc"]["pages"][row_m["id"]]["props"]["c_note"] == "edited-by-member"
        assert st_o_check["doc"]["pages"][row_m["id"]]["props"]["c_secret"] == "TOP_SECRET"

        # Member creating a new row in onlyAssigned DB gets auto-assigned to member.actor_id
        st_m2 = member.sync()
        row_new = make_page("Member Created Row", parent=host_p["id"])
        row_new["db"] = db_id
        row_new["props"] = {"c_note": "auto-assign-test"}
        db_m2 = copy.deepcopy(st_m2["doc"]["dbs"][db_id])
        db_m2["order"].append(row_new["id"])
        member.commit(st_m2, pages={row_new["id"]: row_new}, dbs={db_id: db_m2}, expected=200)
        st_o_final = owner.sync()
        assert st_o_final["doc"]["pages"][row_new["id"]]["props"].get("c_owner") == [member.actor_id]

        # Member attempting to alter schema (add column) must be rejected (403)
        st_m3 = member.sync()
        bad_db = copy.deepcopy(st_m3["doc"]["dbs"][db_id])
        bad_db["columns"].append({"id": "c_illegal", "name": "Illegal", "type": "text", "options": []})
        member.commit(st_m3, dbs={db_id: bad_db}, expected=403)
        return {"db_id": db_id, "only_assigned_and_readonly_enforced": True}

    record("S1-08", "Database row-level & column-level RBAC (onlyAssigned, readOnly, auto-assign)", s1_08)

    # S1-09: Team Spaces, membership request/approval, move-space, inheritance toggle & access requests
    def s1_09():
        owner = ctx["owner"]
        member = ctx["member"]
        _, sp_res = owner.team(
            "space", expected=200, name="Engineering Space", kind="space", visibility="closed", role=4
        )
        space_id = sp_res["id"]
        assert space_id

        # Member requests to join closed space; Owner approves membership
        member.team("request-space", expected=200, id=space_id)
        _, me_o = owner.team("me", expected=200)
        sp_info = next(s for s in me_o["spaces"] if s["id"] == space_id)
        assert member.actor_id in sp_info["requests"]
        owner.team("membership", expected=200, id=space_id, user=member.actor_id, role=4)

        # Owner creates root + child page, moves root into Team Space -> member inherits both
        st_o = owner.sync()
        sp_root = make_page("Space Root Doc")
        sp_child = make_page("Space Child Secret", parent=sp_root["id"])
        sp_root["blocks"].append(make_block("page", "", page=sp_child["id"]))
        owner.commit(st_o, pages={sp_root["id"]: sp_root, sp_child["id"]: sp_child}, expected=200)
        owner.team("move-space", expected=200, page=sp_root["id"], space=space_id)

        st_m = member.sync()
        assert sp_root["id"] in st_m["doc"]["pages"] and st_m["areas"][sp_root["id"]] == space_id
        assert sp_child["id"] in st_m["doc"]["pages"] and st_m["roles"][sp_child["id"]] == 4

        # Break inheritance on child -> access bumps -> member loses visibility
        acc_before = st_m["access"]
        owner.team("inherit", expected=200, page=sp_child["id"], on=False)
        st_m2 = member.sync(since=st_m["rev"], access=acc_before)
        assert st_m2["full"] is True and st_m2["access"] != acc_before
        assert sp_child["id"] not in st_m2["doc"]["pages"]

        # Member requests access to the hidden child -> appears in owner's sharing requests & inbox
        member.team("request", expected=200, page=sp_child["id"])
        _, sh = owner.team("sharing", expected=200, page=sp_child["id"])
        assert member.actor_id in sh["requests"]
        owner.team("dismiss-request", expected=200, page=sp_child["id"], target=member.actor_id)

        # Restore inheritance -> member sees child again; then dissolve space -> root stays in owner mine
        owner.team("inherit", expected=200, page=sp_child["id"], on=True)
        assert sp_child["id"] in member.sync()["doc"]["pages"]
        owner.team("remove-space", expected=200, id=space_id)
        st_o_after = owner.sync()
        assert sp_root["id"] in st_o_after["doc"]["pages"] and st_o_after["areas"][sp_root["id"]] == "mine"
        assert sp_root["id"] not in member.sync()["doc"]["pages"]
        return {"space_id": space_id, "inheritance_and_requests": "passed"}

    record("S1-09", "Team Spaces, join requests, move-space, inheritance toggle & space removal", s1_09)

    # S1-10: Trash/Restore/Permanent Purge + ID-reuse 409, Point-in-time History, Sidebar 409 lock & Portraits
    def s1_10():
        owner = ctx["owner"]
        st = owner.sync()
        p = make_page("Lifecycle v1", blocks=[make_block("text", "Body version 1")])
        _, s1 = owner.commit(st, pages={p["id"]: p}, expected=200)
        rev_v1 = s1["versions"]["pages"][p["id"]]

        # Edit to v2
        p2 = copy.deepcopy(s1["doc"]["pages"][p["id"]])
        p2["title"] = "Lifecycle v2"
        p2["blocks"][0]["html"] = "Body version 2"
        _, s2 = owner.commit(s1, pages={p["id"]: p2}, expected=200)

        # Point-in-time history retrieval returns exact v1 content
        _, hist_list = owner.team("history", expected=200, page=p["id"])
        assert len(hist_list["history"]) >= 2
        _, hist_v1 = owner.team("history", expected=200, page=p["id"], rev=rev_v1)
        assert hist_v1["history"]["title"] == "Lifecycle v1"
        assert hist_v1["history"]["blocks"][0]["html"] == "Body version 1"

        # Soft trash -> restore -> purge of active page rejected (403) -> re-trash -> permanent purge -> ID reuse 409
        p_trash = copy.deepcopy(s2["doc"]["pages"][p["id"]])
        p_trash["trash"] = int(time.time() * 1000)
        _, s3 = owner.commit(s2, pages={p["id"]: p_trash}, expected=200)
        p_rest = copy.deepcopy(s3["doc"]["pages"][p["id"]])
        p_rest["trash"] = 0
        _, s4 = owner.commit(s3, pages={p["id"]: p_rest}, expected=200)
        # Purging an active (non-trashed) page must be rejected with 403
        owner.commit(s4, pages={p["id"]: None}, expected=403)
        p_trash2 = copy.deepcopy(s4["doc"]["pages"][p["id"]])
        p_trash2["trash"] = int(time.time() * 1000)
        _, s4b = owner.commit(s4, pages={p["id"]: p_trash2}, expected=200)
        acc_before_purge = s4b["access"]
        _, s5 = owner.commit(s4b, pages={p["id"]: None}, expected=200)
        assert s5["access"] != acc_before_purge
        assert p["id"] not in owner.sync()["doc"]["pages"]

        # Re-creating a page with a permanently purged ID must be rejected with 409
        st_now = owner.sync()
        p_reuse = make_page("Reused ID Attempt")
        p_reuse["id"] = p["id"]
        owner.commit(st_now, pages={p["id"]: p_reuse}, expected=409)

        # Sidebar layout optimistic concurrency lock (version=0 -> 1, stale version=0 -> 409)
        tabs = [
            {
                "id": "home",
                "name": "主页",
                "shortcuts": ["add", "library"],
                "sections": ["recent", "private"],
                "options": {"private": {"limit": 0, "sort": "default", "source": "all"}},
            }
        ]
        _, sb1 = owner.team("sidebar-save", expected=200, version=0, tabs=tabs)
        assert sb1["version"] == 1
        _, clash = owner.team("sidebar-save", expected=409, version=0, tabs=tabs)
        assert clash["sidebar"] == sb1 and "doc" not in clash
        assert isinstance(clash["access"], int)

        # Account portrait recipe save (with optimistic lock on previous) & readback via me()
        recipe = "a1:012301230120"
        _, me_before = owner.team("me", expected=200)
        prev_portrait = me_before["user"].get("portrait") or ""
        owner.team("portrait-save", expected=200, previous=prev_portrait, portrait=recipe)
        owner.team("portrait-save", expected=409, previous="wrong", portrait=recipe)
        _, me_after = owner.team("me", expected=200)
        assert me_after["user"]["portrait"] == recipe
        return {"purged_id": p["id"], "sidebar_version": sb1["version"], "portrait_ok": True}

    record("S1-10", "History point-in-time, trash/purge ID-reuse 409, sidebar lock & portrait", s1_10)
    return ctx
