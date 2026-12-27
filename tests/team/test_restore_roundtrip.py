"""End-to-end behavior contracts for restore & roundtrip integrity across
page references, related databases, attachments, and role boundaries.

Shared by Python ASGI (`pytest`) and the native Rust wire adapter
(`tests/rust_team_compat.py`). Uses only disposable in-memory/tmp fixtures.
"""

from __future__ import annotations

from copy import deepcopy

from conftest import ORIGIN, PW, add, commit, connect, post

import notebook_api as api
from team.core import Site, uid
from team.http import app_for
from team.maintenance import copy_site


def _make_table_view(name="All", **extra):
    return {
        "id": uid(),
        "name": name,
        "layout": "table",
        "widths": {},
        "wrap": {},
        "calc": {},
        "sorts": [],
        "hidden": [],
        "filters": [],
        **extra,
    }


def _open_public(app, owner, pid, role=1, **settings):
    post(owner, "link", page=pid, role=role, **settings)
    path = "/s/" + post(owner, "sharing", page=pid)["public"]["code"]
    guest = connect(app)
    assert guest.get(path + "/").status_code == 200
    return guest, path, post(guest, "sync", path=path)


def _upload(client, payload: bytes, mime: str, prefix: str = "") -> str:
    res = client.post(
        prefix + "/api/assets",
        content=payload,
        headers={"Content-Type": mime},
    )
    assert res.status_code == 200, (res.status_code, res.text[:300])
    return res.json()["id"]


def _build_related_workspace(app, owner):
    """Create linked source/target databases, rollup/formula/file columns, rules, and roles."""
    editor = add(app, owner, "rel-editor")
    viewer = add(app, owner, "rel-viewer", "guest", post(owner, "sync")["doc"]["home"], 1)
    ed_uid = post(editor, "me")["user"]["id"]
    vw_uid = post(viewer, "me")["user"]["id"]

    # Private target database owned by owner (never shared with editor/viewer/public).
    state = post(owner, "sync")
    secret_host = api.make_page("Secret Target Host")
    secret_db_id = uid()
    secret_db = {
        "id": secret_db_id,
        "title": "Secret Targets",
        "page": secret_host["id"],
        "seq": 1,
        "order": [],
        "templates": [],
        "columns": [{"id": "title", "type": "title", "name": "Name", "width": 180, "options": []}],
    }
    secret_host["blocks"] = [api.make_block("database", db=secret_db_id, views=[_make_table_view()])]
    secret_row = api.make_page("Confidential Milestone", secret_host["id"], db=secret_db_id, num=1)
    secret_db["order"].append(secret_row["id"])

    # Shared target database: Projects (with numeric budget for rollup).
    proj_host = api.make_page("Projects Host")
    proj_db_id = uid()
    proj_db = {
        "id": proj_db_id,
        "title": "Projects",
        "page": proj_host["id"],
        "seq": 1,
        "order": [],
        "templates": [],
        "columns": [
            {"id": "title", "type": "title", "name": "Project", "width": 180, "options": []},
            {"id": "budget", "type": "number", "name": "Budget", "width": 120, "options": []},
        ],
    }
    proj_host["blocks"] = [api.make_block("database", db=proj_db_id, views=[_make_table_view()])]
    proj_row = api.make_page("Project Alpha", proj_host["id"], db=proj_db_id, num=1)
    proj_row["props"] = {"budget": 120}
    proj_db["order"].append(proj_row["id"])

    # Source database: Tasks with relation (visible + private), rollup, formula, restricted text/file cols.
    secret_bytes = b"\x89PNG\r\n\x1a\nsecret-column-attachment"
    secret_asset = _upload(owner, secret_bytes, "image/png")
    open_bytes = b"public-record-attachment-payload"
    open_asset = _upload(owner, open_bytes, "application/pdf")

    task_host = api.make_page("Tasks Host")
    task_db_id = uid()
    task_db = {
        "id": task_db_id,
        "title": "Tasks",
        "page": task_host["id"],
        "seq": 1,
        "order": [],
        "templates": [],
        "columns": [
            {"id": "title", "type": "title", "name": "Task", "width": 200, "options": []},
            {"id": "rel_open", "type": "relation", "name": "Project", "width": 160, "target": proj_db_id, "options": []},
            {"id": "rel_secret", "type": "relation", "name": "SecretRef", "width": 160, "target": secret_db_id, "options": []},
            {
                "id": "roll_budget",
                "type": "rollup",
                "name": "TotalBudget",
                "width": 140,
                "rel": "rel_open",
                "prop": "budget",
                "aggregation": "sum",
                "options": [],
            },
            {"id": "calc_double", "type": "formula", "name": "DoubleBudget", "width": 140, "formula": 'prop("TotalBudget") * 2', "options": []},
            {"id": "open_files", "type": "file", "name": "Attachments", "width": 160, "options": []},
            {"id": "secret_note", "type": "text", "name": "ConfidentialNote", "width": 160, "options": []},
            {"id": "secret_files", "type": "file", "name": "ConfidentialFiles", "width": 160, "options": []},
        ],
    }
    task_source_block = api.make_block("database", db=task_db_id, views=[_make_table_view("All Tasks")])
    task_host["blocks"] = [
        api.make_block("text", "Task host intro v1"),
        task_source_block,
    ]
    task_row = api.make_page("Ship Release", task_host["id"], db=task_db_id, num=1)
    task_row["blocks"] = [api.make_block("text", "Record body v1")]
    task_row["props"] = {
        "rel_open": [proj_row["id"]],
        "rel_secret": [secret_row["id"]],
        "open_files": [{"asset": open_asset, "name": "guide.pdf", "mime": "application/pdf", "size": len(open_bytes)}],
        "secret_note": "top-secret-memo",
        "secret_files": [{"asset": secret_asset, "name": "internal.png", "mime": "image/png", "size": len(secret_bytes)}],
    }
    task_db["order"].append(task_row["id"])

    # Dashboard page hosting a linked view of Tasks.
    dashboard = api.make_page("Ops Dashboard")
    linked_view = _make_table_view("Linked Tasks", filters=[{"col": "rel_open", "op": "contains", "value": proj_row["id"]}])
    linked_block = api.make_block("database", db=task_db_id, linked=True, views=[linked_view])
    dashboard["blocks"] = [api.make_block("text", "Dashboard summary"), linked_block]

    commit(
        owner,
        state,
        {
            secret_host["id"]: secret_host,
            secret_row["id"]: secret_row,
            proj_host["id"]: proj_host,
            proj_row["id"]: proj_row,
            task_host["id"]: task_host,
            task_row["id"]: task_row,
            dashboard["id"]: dashboard,
        },
        {
            secret_db_id: secret_db,
            proj_db_id: proj_db,
            task_db_id: task_db,
        },
    )

    # Hide secret_note and secret_files from non-owners.
    post(
        owner,
        "rules",
        page=task_host["id"],
        db=task_db_id,
        rules={
            "columns": {
                "secret_note": {"default": 0, "grants": {}},
                "secret_files": {"default": 0, "grants": {}},
            }
        },
    )
    for pid in (proj_host["id"], task_host["id"], dashboard["id"]):
        post(owner, "grant", page=pid, target=ed_uid, role=4)
        post(owner, "grant", page=pid, target=vw_uid, role=1)

    return {
        "editor": editor,
        "viewer": viewer,
        "ed_uid": ed_uid,
        "vw_uid": vw_uid,
        "secret_host": secret_host["id"],
        "secret_db": secret_db_id,
        "secret_row": secret_row["id"],
        "proj_host": proj_host["id"],
        "proj_db": proj_db_id,
        "proj_row": proj_row["id"],
        "task_host": task_host["id"],
        "task_db": task_db_id,
        "task_row": task_row["id"],
        "dashboard": dashboard["id"],
        "open_asset": open_asset,
        "open_bytes": open_bytes,
        "secret_asset": secret_asset,
        "secret_bytes": secret_bytes,
    }


def test_history_restore_preserves_page_refs_subpages_and_redacts_revoked_targets(server):
    """Restoring page history keeps live subpage trees and bidirectional/table refs,
    redacts revoked targets without forging private links, and survives Trash restore."""
    app, owner, _ = server
    peer = add(app, owner, "ref-peer")
    owner_uid = post(owner, "me")["user"]["id"]

    # Peer creates a private target and temporarily grants owner read access.
    peer_state = post(peer, "sync")
    revoked_target = api.make_page("Peer Secret Spec")
    commit(peer, peer_state, {revoked_target["id"]: revoked_target})
    post(peer, "grant", page=revoked_target["id"], target=owner_uid, role=1)

    # Owner builds root (v1) with child_v1, bidirectional inline + table mentions, and peer_note ref.
    state = post(owner, "sync")
    root_id = state["doc"]["home"]
    root = deepcopy(state["doc"]["pages"][root_id])
    child_v1 = api.make_page("Milestone v1", root_id)
    sibling = api.make_page("Cross Peer Page")

    ref_child = f'<a href="#/{child_v1["id"]}" class="mention" data-ref="{child_v1["id"]}">Milestone v1</a>'
    ref_sibling = f'<a href="#/{sibling["id"]}" class="mention" data-ref="{sibling["id"]}">Cross Peer Page</a>'
    ref_revoked = f'<a href="#/{revoked_target["id"]}" class="mention" data-ref="{revoked_target["id"]}">Peer Secret Spec</a>'
    ref_root = f'<a href="#/{root_id}" class="mention" data-ref="{root_id}">Root v1</a>'

    child_v1["blocks"] = [api.make_block("text", f"Back to {ref_root}")]
    sibling["blocks"] = [api.make_block("text", f"Points to {ref_child}")]

    b_intro = api.make_block("text", f"Draft v1 referencing {ref_child} and {ref_sibling}")
    b_secret_inline = api.make_block("text", f"Temporary ref: {ref_revoked}")
    b_table = api.make_block(
        "table",
        widths=[180, 180],
        cells=[
            ["Item", "Reference"],
            ["Live", ref_sibling],
            ["Revoked", ref_revoked],
        ],
    )
    b_child_v1 = api.make_block("page", page=child_v1["id"])
    b_secret_link = api.make_block("link", page=revoked_target["id"])
    b_toggle = api.make_block("toggle", "Archived Notes", closed=True)

    root["title"] = "Release Plan v1"
    root["blocks"] = [b_intro, b_secret_inline, b_table, b_child_v1, b_secret_link, b_toggle]
    commit(
        owner,
        state,
        {root_id: root, child_v1["id"]: child_v1, sibling["id"]: sibling},
    )
    v1_state = post(owner, "sync")
    v1_rev = v1_state["versions"]["pages"][root_id]

    # v2: owner edits prose, removes revoked_target refs, and adds child_v2 nested inside the toggle.
    child_v2 = api.make_page("Milestone v2", root_id)
    b_child_v2 = api.make_block("page", page=child_v2["id"], depth=1)
    root_v2 = deepcopy(v1_state["doc"]["pages"][root_id])
    root_v2["title"] = "Release Plan v2"
    root_v2["blocks"] = [
        {**b_intro, "html": "Draft v2 without cross refs"},
        b_child_v1,
        {**b_toggle, "closed": False},
        b_child_v2,
    ]
    commit(owner, v1_state, {root_id: root_v2, child_v2["id"]: child_v2})

    # Peer revokes owner's access to revoked_target.
    post(peer, "grant", page=revoked_target["id"], target=owner_uid, role=0)

    # Share root with editor (4), viewer (1), guest commenter (2), and public read-only link (children=True).
    editor = add(app, owner, "hist-editor")
    viewer = add(app, owner, "hist-viewer", "guest", root_id, 1)
    commenter = add(app, owner, "hist-commenter", "guest", root_id, 2)
    ed_uid = post(editor, "me")["user"]["id"]
    post(owner, "grant", page=root_id, target=ed_uid, role=4)
    post(owner, "grant", page=sibling["id"], target=ed_uid, role=1)
    visitor, pub_path, pub_snap = _open_public(app, owner, root_id, role=1, children=True)
    assert pub_snap["roles"][root_id] == 1 and pub_snap["roles"][child_v1["id"]] == 1

    # Role boundary: only FULL (5) may read history; lower roles and public links get 403.
    for actor, prefix in ((editor, ""), (viewer, ""), (commenter, ""), (visitor, pub_path)):
        post(actor, "history", 403, path=prefix, page=root_id)
        post(actor, "history", 403, path=prefix, page=root_id, rev=v1_rev)

    # Owner reads v1 history: revoked target ID and title must be redacted, link block stripped.
    hist_v1 = post(owner, "history", page=root_id, rev=v1_rev)["history"]
    assert revoked_target["id"] not in str(hist_v1)
    assert "Peer Secret Spec" not in str(hist_v1)
    assert all(b.get("page") != revoked_target["id"] for b in hist_v1["blocks"])
    assert "data-bl-private" in hist_v1["blocks"][1]["html"]
    assert "data-bl-private" in hist_v1["blocks"][2]["cells"][2][1]
    assert sibling["id"] in hist_v1["blocks"][2]["cells"][1][1]

    # Attempting to commit the unstripped data-bl-private marker from v1 onto v2 must be rejected (409).
    cur = post(owner, "sync")
    forged = deepcopy(cur["doc"]["pages"][root_id])
    forged["blocks"] = deepcopy(hist_v1["blocks"])
    commit(owner, cur, {root_id: forged}, status=409)

    # Safe restore of v1 authorized content while keeping live child_v2 (depth reset to 0) and child_v1.
    restored_blocks = [
        deepcopy(hist_v1["blocks"][0]),  # intro with child_v1 + sibling mentions
        {
            **deepcopy(hist_v1["blocks"][2]),
            "cells": [
                hist_v1["blocks"][2]["cells"][0],
                hist_v1["blocks"][2]["cells"][1],
                ["Revoked", "cleared"],
            ],
        },
        deepcopy(b_child_v1),
        deepcopy(b_toggle),
        {**deepcopy(b_child_v2), "depth": 0},
    ]
    restored_root = deepcopy(cur["doc"]["pages"][root_id])
    restored_root["title"] = hist_v1["title"]
    restored_root["blocks"] = restored_blocks
    commit(owner, cur, {root_id: restored_root})

    after_restore = post(owner, "sync")["doc"]
    assert after_restore["pages"][root_id]["title"] == "Release Plan v1"
    assert after_restore["pages"][child_v1["id"]]["parent"] == root_id
    assert after_restore["pages"][child_v2["id"]]["parent"] == root_id
    assert sibling["id"] in after_restore["pages"][root_id]["blocks"][1]["cells"][1][1]
    assert after_restore["pages"][root_id]["blocks"][-1]["depth"] == 0

    # Editor sees sibling ref; viewer/public see child_v1 & child_v2 while unshared sibling is redacted.
    ed_doc = post(editor, "sync")["doc"]
    assert sibling["id"] in ed_doc["pages"][root_id]["blocks"][1]["cells"][1][1]
    assert child_v1["id"] in ed_doc["pages"] and child_v2["id"] in ed_doc["pages"]
    pub_after = post(visitor, "sync", path=pub_path)["doc"]
    assert sibling["id"] not in str(pub_after)
    assert "data-bl-private" in pub_after["pages"][root_id]["blocks"][1]["cells"][1][1]
    assert child_v1["id"] in pub_after["pages"] and child_v2["id"] in pub_after["pages"]

    # Trash child_v1 -> non-owners lose access and inline ref to child_v1 redacts cleanly;
    # restoring child_v1 from Trash restores both block and inline data-ref without dangling links.
    cur = post(owner, "sync")
    trashed_child = dict(cur["doc"]["pages"][child_v1["id"]], trash=1700000000000)
    commit(owner, cur, {child_v1["id"]: trashed_child})
    vw_trashed = post(viewer, "sync")["doc"]
    assert child_v1["id"] not in vw_trashed["pages"]
    assert child_v1["id"] not in str(vw_trashed["pages"][root_id])
    assert "data-bl-private" in vw_trashed["pages"][root_id]["blocks"][0]["html"]

    cur = post(owner, "sync")
    recovered_child = deepcopy(cur["doc"]["pages"][child_v1["id"]])
    recovered_child.pop("trash")
    commit(owner, cur, {child_v1["id"]: recovered_child})
    vw_recovered = post(viewer, "sync")["doc"]
    assert child_v1["id"] in vw_recovered["pages"]
    assert vw_recovered["pages"][child_v1["id"]]["parent"] == root_id
    assert any(b.get("page") == child_v1["id"] for b in vw_recovered["pages"][root_id]["blocks"])
    assert child_v1["id"] in vw_recovered["pages"][root_id]["blocks"][0]["html"]
    assert root_id in vw_recovered["pages"][child_v1["id"]]["blocks"][0]["html"]

    # Undo back to v2 restores v2 title/blocks while keeping child_v1 and child_v2 intact.
    cur = post(owner, "sync")
    commit(owner, cur, {root_id: root_v2})
    undone = post(owner, "sync")["doc"]
    assert undone["pages"][root_id]["title"] == "Release Plan v2"
    assert undone["pages"][child_v1["id"]]["parent"] == root_id
    assert undone["pages"][child_v2["id"]]["parent"] == root_id


def test_related_database_restore_preserves_relations_linked_views_and_rules(server):
    """Restoring host pages, record history, or trashed databases preserves
    relation targets, rollup/formula definitions, linked views, and column ACL rules."""
    app, owner, _ = server
    env = _build_related_workspace(app, owner)
    editor, viewer = env["editor"], env["viewer"]
    visitor, pub_path, _ = _open_public(app, owner, env["task_host"], role=1, records=True)

    # 1) Role projections strip inaccessible relation target/mirror and hidden columns/files.
    for actor, prefix in ((editor, ""), (viewer, ""), (visitor, pub_path)):
        snap = post(actor, "sync", path=prefix)
        doc = snap["doc"]
        task_db = doc["dbs"][env["task_db"]]
        task_row = doc["pages"][env["task_row"]]
        cols = {c["id"]: c for c in task_db["columns"]}
        assert "secret_note" not in cols and "secret_files" not in cols
        assert "top-secret-memo" not in str(snap)
        assert env["secret_db"] not in str(snap) and env["secret_row"] not in str(snap)
        assert "target" not in cols["rel_secret"]
        assert task_row["props"].get("rel_secret", []) == []
        assert cols["roll_budget"]["type"] == "rollup" and cols["calc_double"]["type"] == "formula"
        # Public link on task_host cannot see unlinked proj_host, so rel_open target is also stripped for public.
        if prefix:
            assert task_row["props"].get("rel_open", []) == []
        else:
            assert cols["rel_open"]["target"] == env["proj_db"]
            assert task_row["props"]["rel_open"] == [env["proj_row"]]
            dash_block = doc["pages"][env["dashboard"]]["blocks"][1]
            assert dash_block["linked"] is True and dash_block["db"] == env["task_db"]
        # Restricted file column attachment is 404 for non-owners; open file column attachment is 200.
        assert actor.get(prefix + "/api/assets/" + env["secret_asset"]).status_code == 404
        res = actor.get(prefix + "/api/assets/" + env["open_asset"])
        assert res.status_code == 200 and res.content == env["open_bytes"]

    # Editor cannot smuggle the restricted file column's asset onto their own page.
    ed_state = post(editor, "sync")
    ed_own = api.make_page("Editor Personal")
    ed_own["blocks"] = [
        api.make_block("image", media={"asset": env["secret_asset"], "name": "stolen.png", "mime": "image/png"})
    ]
    commit(editor, ed_state, {ed_own["id"]: ed_own}, status=403)

    # 2) Editor edits visible title on task_row -> server preserves hidden rel_secret, secret_note, secret_files.
    ed_row = deepcopy(ed_state["doc"]["pages"][env["task_row"]])
    ed_row["title"] = "Ship Release (Edited)"
    commit(editor, ed_state, {env["task_row"]: ed_row})
    owner_after_ed = post(owner, "sync")
    full_row = owner_after_ed["doc"]["pages"][env["task_row"]]
    assert full_row["title"] == "Ship Release (Edited)"
    assert full_row["props"]["rel_secret"] == [env["secret_row"]]
    assert full_row["props"]["secret_note"] == "top-secret-memo"
    assert full_row["props"]["secret_files"][0]["asset"] == env["secret_asset"]

    # 3) Owner edits task_host & task_row to v2, then restores both from history while preserving DB/props.
    host_v1_rev = owner_after_ed["versions"]["pages"][env["task_host"]]
    row_v1_rev = owner_after_ed["versions"]["pages"][env["task_row"]]
    host_v2 = deepcopy(owner_after_ed["doc"]["pages"][env["task_host"]])
    host_v2["blocks"][0]["html"] = "Task host intro v2"
    row_v2 = deepcopy(full_row)
    row_v2["blocks"][0]["html"] = "Record body v2"
    commit(owner, owner_after_ed, {env["task_host"]: host_v2, env["task_row"]: row_v2})

    hist_host = post(owner, "history", page=env["task_host"], rev=host_v1_rev)["history"]
    hist_row = post(owner, "history", page=env["task_row"], rev=row_v1_rev)["history"]
    assert hist_host["blocks"][0]["html"] == "Task host intro v1"
    assert hist_row["blocks"][0]["html"] == "Record body v1"

    cur = post(owner, "sync")
    restored_host = deepcopy(cur["doc"]["pages"][env["task_host"]])
    restored_host["blocks"][0] = deepcopy(hist_host["blocks"][0])
    restored_row = deepcopy(cur["doc"]["pages"][env["task_row"]])
    restored_row["blocks"] = deepcopy(hist_row["blocks"])
    commit(owner, cur, {env["task_host"]: restored_host, env["task_row"]: restored_row})

    after_hist = post(owner, "sync")["doc"]
    assert after_hist["pages"][env["task_host"]]["blocks"][0]["html"] == "Task host intro v1"
    assert after_hist["pages"][env["task_row"]]["blocks"][0]["html"] == "Record body v1"
    assert after_hist["pages"][env["task_row"]]["props"]["rel_open"] == [env["proj_row"]]
    assert after_hist["pages"][env["task_row"]]["props"]["rel_secret"] == [env["secret_row"]]
    assert after_hist["pages"][env["task_row"]]["props"]["secret_note"] == "top-secret-memo"
    assert after_hist["pages"][env["task_row"]]["props"]["secret_files"][0]["asset"] == env["secret_asset"]
    assert after_hist["pages"][env["dashboard"]]["blocks"][1]["db"] == env["task_db"]

    # 4) Trash protection when linked view exists, then trash + restore after removing linked view.
    cur = post(owner, "sync")
    source_blk = cur["doc"]["pages"][env["task_host"]]["blocks"][1]
    pruned_host = dict(cur["doc"]["pages"][env["task_host"]], blocks=[cur["doc"]["pages"][env["task_host"]]["blocks"][0]])
    trashed_db = dict(
        cur["doc"]["dbs"][env["task_db"]],
        trash=1700000001000,
        removed={"block": source_blk, "index": 1, "rows": [env["task_row"]]},
    )
    trashed_row = dict(cur["doc"]["pages"][env["task_row"]], trash=1700000001000)
    commit(owner, cur, {env["task_host"]: pruned_host, env["task_row"]: trashed_row}, {env["task_db"]: trashed_db})
    # Because Ops Dashboard still has a live linked view, server must keep db_tasks and task_row alive.
    kept = post(owner, "sync")["doc"]
    assert not kept["dbs"][env["task_db"]].get("trash")
    assert not kept["pages"][env["task_row"]].get("trash")

    # Remove the linked view on Ops Dashboard -> now trashing db_tasks succeeds, and restoring brings everything back.
    cur = post(owner, "sync")
    dash_clear = dict(cur["doc"]["pages"][env["dashboard"]], blocks=[cur["doc"]["pages"][env["dashboard"]]["blocks"][0]])
    commit(
        owner,
        cur,
        {env["dashboard"]: dash_clear, env["task_row"]: dict(cur["doc"]["pages"][env["task_row"]], trash=1700000002000)},
        {
            env["task_db"]: dict(
                cur["doc"]["dbs"][env["task_db"]],
                trash=1700000002000,
                removed={"block": source_blk, "index": 1, "rows": [env["task_row"]]},
            )
        },
    )
    assert post(owner, "sync")["doc"]["dbs"][env["task_db"]]["trash"] == 1700000002000
    vw_trashed = post(viewer, "sync")["doc"]
    assert env["task_row"] not in vw_trashed["pages"]
    assert vw_trashed["dbs"][env["task_db"]]["order"] == []
    assert "removed" not in vw_trashed["dbs"][env["task_db"]]
    assert viewer.get("/api/assets/" + env["open_asset"]).status_code == 404

    # Restore db_tasks, task_row, source block, and linked view.
    cur = post(owner, "sync")
    revived_db = deepcopy(cur["doc"]["dbs"][env["task_db"]])
    revived_db.pop("trash")
    revived_db.pop("removed", None)
    revived_row = deepcopy(cur["doc"]["pages"][env["task_row"]])
    revived_row.pop("trash")
    revived_host = deepcopy(cur["doc"]["pages"][env["task_host"]])
    revived_host["blocks"].append(source_blk)
    revived_dash = deepcopy(cur["doc"]["pages"][env["dashboard"]])
    revived_dash["blocks"].append(api.make_block("database", db=env["task_db"], linked=True, views=[_make_table_view("Restored Link")]))
    commit(
        owner,
        cur,
        {env["task_host"]: revived_host, env["task_row"]: revived_row, env["dashboard"]: revived_dash},
        {env["task_db"]: revived_db},
    )
    final_owner = post(owner, "sync")["doc"]
    assert final_owner["pages"][env["task_row"]]["props"]["rel_open"] == [env["proj_row"]]
    assert final_owner["pages"][env["task_row"]]["props"]["rel_secret"] == [env["secret_row"]]
    assert final_owner["pages"][env["task_row"]]["props"]["secret_note"] == "top-secret-memo"
    final_viewer = post(viewer, "sync")["doc"]
    assert env["task_db"] in final_viewer["dbs"]
    assert final_viewer["pages"][env["task_row"]]["props"]["rel_open"] == [env["proj_row"]]
    assert "secret_note" not in final_viewer["pages"][env["task_row"]]["props"]
    assert viewer.get("/api/assets/" + env["secret_asset"]).status_code == 404
    assert viewer.get("/api/assets/" + env["open_asset"]).content == env["open_bytes"]


def test_attachment_lifecycle_across_history_restore_undo_and_ownership_transfer(server):
    """Attachments keep exact bytes and MIME headers across history restore, undo,
    role boundaries (owner / co-full / editor / viewer / public / outsider), and ownership transfer."""
    app, owner, _ = server
    png_bytes = b"\x89PNG\r\n\x1a\n" + b"png-v1-body" * 64
    pdf_bytes = b"%PDF-1.7\n%v1-report-binary\x00\xff\n"
    mp4_bytes = b"\x00\x00\x00\x18ftypmp42" + b"video-v2-payload" * 64

    a_png = _upload(owner, png_bytes, "image/png")
    a_pdf = _upload(owner, pdf_bytes, "application/pdf")
    a_mp4 = _upload(owner, mp4_bytes, "video/mp4")

    state = post(owner, "sync")
    pid = state["doc"]["home"]
    p_v1 = deepcopy(state["doc"]["pages"][pid])
    p_v1["title"] = "Media Spec v1"
    p_v1["cover"] = {"asset": a_png, "name": "cover.png", "mime": "image/png", "size": len(png_bytes)}
    p_v1["blocks"] = [
        api.make_block("image", media={"asset": a_png, "name": "diagram.png", "mime": "image/png", "size": len(png_bytes)}),
        api.make_block("file", media={"asset": a_pdf, "name": "report.pdf", "mime": "application/pdf", "size": len(pdf_bytes)}),
    ]
    commit(owner, state, {pid: p_v1})
    v1_state = post(owner, "sync")
    v1_rev = v1_state["versions"]["pages"][pid]

    co_full = add(app, owner, "media-cofull")
    editor = add(app, owner, "media-editor")
    viewer = add(app, owner, "media-viewer", "guest", pid, 1)
    outsider = add(app, owner, "media-outsider")
    co_uid = post(co_full, "me")["user"]["id"]
    ed_uid = post(editor, "me")["user"]["id"]
    post(owner, "grant", page=pid, target=co_uid, role=5)
    post(owner, "grant", page=pid, target=ed_uid, role=4)
    visitor, pub_path, _ = _open_public(app, owner, pid, role=1)

    # At v1: all authorized actors download exact bytes + safe MIME/headers; outsider gets 404.
    for actor, prefix in ((owner, ""), (co_full, ""), (editor, ""), (viewer, ""), (visitor, pub_path)):
        r_png = actor.get(prefix + "/api/assets/" + a_png)
        assert r_png.status_code == 200 and r_png.content == png_bytes
        assert r_png.headers["content-type"].startswith("image/png")
        r_pdf = actor.get(prefix + "/api/assets/" + a_pdf)
        assert r_pdf.status_code == 200 and r_pdf.content == pdf_bytes
        assert r_pdf.headers["content-type"].startswith("application/octet-stream")
        assert "attachment" in r_pdf.headers.get("content-disposition", "")
    assert outsider.get("/api/assets/" + a_png).status_code == 404
    assert outsider.get("/api/assets/" + a_pdf).status_code == 404

    # v2 replaces png+pdf with mp4.
    cur = post(owner, "sync")
    p_v2 = deepcopy(cur["doc"]["pages"][pid])
    p_v2["title"] = "Media Spec v2"
    p_v2.pop("cover", None)
    p_v2["blocks"] = [
        api.make_block("video", media={"asset": a_mp4, "name": "walkthrough.mp4", "mime": "video/mp4", "size": len(mp4_bytes)})
    ]
    commit(owner, cur, {pid: p_v2})

    # At v2: mp4 is downloadable (including byte range); historical png/pdf stay available ONLY to page owner.
    for actor, prefix in ((owner, ""), (co_full, ""), (editor, ""), (viewer, ""), (visitor, pub_path)):
        r_vid = actor.get(prefix + "/api/assets/" + a_mp4, headers={"Range": "bytes=0-15"})
        assert r_vid.status_code == 206 and r_vid.content == mp4_bytes[:16]
        assert r_vid.headers["content-type"].startswith("video/mp4")
    assert owner.get("/api/assets/" + a_png).content == png_bytes
    assert owner.get("/api/assets/" + a_pdf).content == pdf_bytes
    for actor, prefix in ((co_full, ""), (editor, ""), (viewer, ""), (visitor, pub_path), (outsider, "")):
        assert actor.get(prefix + "/api/assets/" + a_png).status_code == 404
        assert actor.get(prefix + "/api/assets/" + a_pdf).status_code == 404

    # Non-owner with role=5 can read v1 history, but cannot resurrect owner-only historical assets (403).
    hist_for_cofull = post(co_full, "history", page=pid, rev=v1_rev)["history"]
    assert hist_for_cofull["title"] == "Media Spec v1"
    co_cur = post(co_full, "sync")
    commit(co_full, co_cur, {pid: hist_for_cofull}, status=403)

    # Owner restores v1 -> png+pdf become live for everyone authorized; mp4 drops to owner-only version_refs.
    hist_for_owner = post(owner, "history", page=pid, rev=v1_rev)["history"]
    commit(owner, post(owner, "sync"), {pid: hist_for_owner})
    for actor, prefix in ((owner, ""), (co_full, ""), (editor, ""), (viewer, ""), (visitor, pub_path)):
        assert actor.get(prefix + "/api/assets/" + a_png).content == png_bytes
        assert actor.get(prefix + "/api/assets/" + a_pdf).content == pdf_bytes
    assert owner.get("/api/assets/" + a_mp4).content == mp4_bytes
    for actor, prefix in ((co_full, ""), (editor, ""), (viewer, ""), (visitor, pub_path)):
        assert actor.get(prefix + "/api/assets/" + a_mp4).status_code == 404

    # Owner undoes restore back to v2 -> mp4 returns to active refs, png+pdf return to owner-only version_refs.
    commit(owner, post(owner, "sync"), {pid: p_v2})
    for actor, prefix in ((editor, ""), (viewer, ""), (visitor, pub_path)):
        assert actor.get(prefix + "/api/assets/" + a_mp4).content == mp4_bytes
        assert actor.get(prefix + "/api/assets/" + a_png).status_code == 404

    # Transfer ownership to co_full: public link is revoked (410), former owner loses history & version_refs,
    # while new owner gains version_refs access and can restore v1 cleanly.
    post(owner, "transfer", page=pid, target=co_uid)
    assert visitor.get(pub_path + "/api/assets/" + a_mp4).status_code in (401, 410)
    post(visitor, "sync", 410, path=pub_path)
    post(owner, "history", 403, page=pid)
    assert owner.get("/api/assets/" + a_png).status_code == 404
    assert co_full.get("/api/assets/" + a_png).content == png_bytes
    co_hist_v1 = post(co_full, "history", page=pid, rev=v1_rev)["history"]
    commit(co_full, post(co_full, "sync"), {pid: co_hist_v1})
    assert editor.get("/api/assets/" + a_png).content == png_bytes
    assert editor.get("/api/assets/" + a_pdf).content == pdf_bytes


def test_team_backup_restore_preserves_refs_relations_attachments_and_revokes_public_links(server, tmp_path):
    """Restoring a team backup keeps page links, related databases, linked views,
    member ACL/column rules, history, and binary assets, while revoking live public links."""
    app, owner, site = server
    env = _build_related_workspace(app, owner)
    editor = env["editor"]

    # Add a cross-page inline + table mention and a page attachment to task_host.
    note_bytes = b"team-backup-inline-asset-bytes"
    note_asset = _upload(owner, note_bytes, "image/webp")
    cur = post(owner, "sync")
    host = deepcopy(cur["doc"]["pages"][env["task_host"]])
    ref_proj = f'<a href="#/{env["proj_host"]}" class="mention" data-ref="{env["proj_host"]}">Projects Host</a>'
    host["blocks"].append(api.make_block("table", widths=[140, 140], cells=[["Link", ref_proj]]))
    host["blocks"].append(
        api.make_block("image", media={"asset": note_asset, "name": "diagram.webp", "mime": "image/webp", "size": len(note_bytes)})
    )
    commit(owner, cur, {env["task_host"]: host})
    expected_hist_len = len(post(owner, "history", page=env["task_host"])["history"])
    assert expected_hist_len >= 2

    # Publish a public link before backup.
    _, pub_path, _ = _open_public(app, owner, env["task_host"], role=1, records=True)

    backup_dir = tmp_path / "team-backup"
    restored_dir = tmp_path / "team-restored"
    copy_site(site.root, backup_dir)
    copy_site(backup_dir, restored_dir, restore=True, vault=site.keyfile)

    restored_site = Site(restored_dir, origin=ORIGIN, lab=True)
    restored_app = app_for(restored_site)

    # 1) Public link from the source workspace is revoked in the restored copy (410), still alive on source.
    with connect(restored_app) as anon:
        assert anon.get(pub_path + "/").status_code == 410

    # 2) Owner verifies refs, related DBs, linked view, history, and binary assets on restored site.
    with connect(restored_app) as r_owner:
        post(r_owner, "login", username="owner", password=PW)
        r_snap = post(r_owner, "sync")
        r_doc = r_snap["doc"]
        assert env["proj_host"] in r_doc["pages"][env["task_host"]]["blocks"][2]["cells"][0][1]
        assert r_doc["pages"][env["task_row"]]["props"]["rel_open"] == [env["proj_row"]]
        assert r_doc["pages"][env["task_row"]]["props"]["rel_secret"] == [env["secret_row"]]
        assert r_doc["pages"][env["dashboard"]]["blocks"][1]["db"] == env["task_db"]
        assert len(post(r_owner, "history", page=env["task_host"])["history"]) == expected_hist_len
        assert r_owner.get("/api/assets/" + note_asset).content == note_bytes
        assert r_owner.get("/api/assets/" + env["open_asset"]).content == env["open_bytes"]
        assert r_owner.get("/api/assets/" + env["secret_asset"]).content == env["secret_bytes"]

    # 3) Editor keeps granted access and column restrictions on restored site.
    with connect(restored_app) as r_editor:
        post(r_editor, "login", username="rel-editor", password=PW)
        e_snap = post(r_editor, "sync")
        assert e_snap["roles"][env["task_host"]] == 4
        assert "secret_note" not in str(e_snap) and "top-secret-memo" not in str(e_snap)
        assert r_editor.get("/api/assets/" + env["secret_asset"]).status_code == 404
        assert r_editor.get("/api/assets/" + note_asset).content == note_bytes
        assert r_editor.get("/api/assets/" + env["open_asset"]).content == env["open_bytes"]

    # Source workspace public link remains unaffected.
    assert post(owner, "sharing", page=env["task_host"])["public"] is not None
    assert editor.get("/api/assets/" + note_asset).content == note_bytes


def test_import_copy_role_boundaries_and_private_isolation(server):
    """Only members can commit an imported workspace copy (pages, related DBs, attachments);
    guests/public links are rejected, forged private refs/assets fail, and copies stay private."""
    app, owner, _ = server
    owner_snap = post(owner, "sync")
    home_id = owner_snap["doc"]["home"]
    owner_asset = _upload(owner, b"owner-private-blob", "image/png")
    owner_page = deepcopy(owner_snap["doc"]["pages"][home_id])
    owner_page["blocks"].append(
        api.make_block("image", media={"asset": owner_asset, "name": "owner.png", "mime": "image/png", "size": 18})
    )
    commit(owner, owner_snap, {home_id: owner_page})

    member = add(app, owner, "import-member")
    guest = add(app, owner, "import-guest", "guest", home_id, 4)
    visitor, pub_path, pub_snap = _open_public(app, owner, home_id, role=4, uploads=True)

    # Guest (canCreate=False) and public editor cannot import a new root page tree.
    for actor, prefix, snap in (
        (guest, "", post(guest, "sync")),
        (visitor, pub_path, pub_snap),
    ):
        imported = api.make_page("Unauthorized Import")
        commit(actor, snap, {imported["id"]: imported}, path=prefix, status=403)

    # Member cannot smuggle forged data-bl-private placeholders or unowned assets during import.
    # (Python ASGI returns 409 via restore_refs; Rust wire returns 403 via validate_pages.)
    m_snap = post(member, "sync")
    bad_ref_page = api.make_page("Forged Ref Import")
    bad_ref_page["blocks"] = [api.make_block("text", '<span data-bl-private="0">无权限的页面</span>')]
    bad_ref_resp = member.post(
        "/api/team",
        json={
            "action": "commit",
            "delta": {"pages": {bad_ref_page["id"]: bad_ref_page}},
            "versions": m_snap["versions"],
            "since": m_snap["rev"],
            "access": m_snap["access"],
        },
    )
    assert bad_ref_resp.status_code in (403, 409), (bad_ref_resp.status_code, bad_ref_resp.text[:300])
    assert bad_ref_page["id"] not in post(member, "sync")["doc"]["pages"]

    bad_asset_page = api.make_page("Stolen Asset Import")
    bad_asset_page["blocks"] = [
        api.make_block("image", media={"asset": owner_asset, "name": "stolen.png", "mime": "image/png", "size": 18})
    ]
    commit(member, m_snap, {bad_asset_page["id"]: bad_asset_page}, status=403)

    # Member uploads their own binary attachment and imports a full private copy with refs + related DBs + linked view.
    copy_bytes = b"\x89PNG\r\n\x1a\nmember-imported-diagram"
    copy_asset = _upload(member, copy_bytes, "image/png")

    root = api.make_page("Imported Root")
    child = api.make_page("Imported Child", root["id"])
    db_proj_id, db_task_id = uid(), uid()
    proj_rec = api.make_page("Imported Project", root["id"], db=db_proj_id, num=1)
    task_rec = api.make_page("Imported Task", root["id"], db=db_task_id, num=1)
    task_rec["props"] = {
        "rel": [proj_rec["id"]],
        "files": [{"asset": copy_asset, "name": "spec.png", "mime": "image/png", "size": len(copy_bytes)}],
    }
    db_proj = {
        "id": db_proj_id,
        "title": "Imported Projects",
        "page": root["id"],
        "seq": 1,
        "order": [proj_rec["id"]],
        "templates": [],
        "columns": [{"id": "title", "type": "title", "name": "Name", "width": 180, "options": []}],
    }
    db_task = {
        "id": db_task_id,
        "title": "Imported Tasks",
        "page": root["id"],
        "seq": 1,
        "order": [task_rec["id"]],
        "templates": [],
        "columns": [
            {"id": "title", "type": "title", "name": "Task", "width": 180, "options": []},
            {"id": "rel", "type": "relation", "name": "Project", "width": 160, "target": db_proj_id, "options": []},
            {"id": "files", "type": "file", "name": "Files", "width": 160, "options": []},
        ],
    }
    root["blocks"] = [
        api.make_block("page", page=child["id"]),
        api.make_block("table", widths=[140, 140], cells=[["Child", f'<a href="#/{child["id"]}" class="mention" data-ref="{child["id"]}">Imported Child</a>']]),
        api.make_block("database", db=db_proj_id, views=[_make_table_view()]),
        api.make_block("database", db=db_task_id, views=[_make_table_view()]),
        api.make_block("image", media={"asset": copy_asset, "name": "spec.png", "mime": "image/png", "size": len(copy_bytes)}),
    ]
    child["blocks"] = [
        api.make_block("text", f'Back to <a href="#/{root["id"]}" class="mention" data-ref="{root["id"]}">Imported Root</a>'),
        api.make_block("database", db=db_task_id, linked=True, views=[_make_table_view("Child Linked Tasks")]),
    ]
    commit(
        member,
        m_snap,
        {root["id"]: root, child["id"]: child, proj_rec["id"]: proj_rec, task_rec["id"]: task_rec},
        {db_proj_id: db_proj, db_task_id: db_task},
    )

    # Verify private isolation: member has FULL/mine access and valid asset; owner sees nothing.
    m_after = post(member, "sync")
    assert m_after["roles"][root["id"]] == 5 and m_after["areas"][root["id"]] == "mine"
    assert m_after["doc"]["pages"][task_rec["id"]]["props"]["rel"] == [proj_rec["id"]]
    assert m_after["doc"]["pages"][child["id"]]["blocks"][1]["db"] == db_task_id
    assert member.get("/api/assets/" + copy_asset).content == copy_bytes

    owner_after = post(owner, "sync")
    assert root["id"] not in owner_after["doc"]["pages"]
    assert db_task_id not in owner_after["doc"]["dbs"]
    assert owner.get("/api/assets/" + copy_asset).status_code == 404
