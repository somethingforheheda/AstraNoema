"""HTTP compatibility for concurrent block edits.

Verifies Python ASGI and Rust boundless-team produce identical behavior on:
- strict broken-anchor 409 rejection & surviving content protection,
  plus intact-anchor concurrent auto-merges.
- deterministic same-slot concurrent insertion ordering (theirs before mine)
  across head, middle, tail, multi-block runs, reordered intact slots, and DB order.
- full dot-separated 409 conflict `path` format for props, title, block html,
  block fields, delete-vs-edit, and list order conflicts.
"""

from __future__ import annotations

import copy

from conftest import add, commit, post

import notebook_api as api


def _setup_shared_page(app, owner, title, texts):
    member = add(app, owner, f"peer_{api.new_id()[:8]}")
    member_id = post(member, "me")["user"]["id"]
    st = post(owner, "sync")
    blocks = [api.make_block("text", text) for text in texts]
    page = api.make_page(title, st["doc"]["home"])
    page["blocks"] = blocks
    commit(owner, st, {page["id"]: page})
    post(owner, "grant", page=page["id"], target=member_id, role=4)
    return member, member_id, page["id"], blocks


def _block_texts(client, pid):
    return [b["html"] for b in post(client, "sync")["doc"]["pages"][pid]["blocks"]]


def _block_ids(client, pid):
    return [b["id"] for b in post(client, "sync")["doc"]["pages"][pid]["blocks"]]


def test_split_anchor_rejects_with_409_and_protects_surviving_content(server):
    app, owner, _ = server

    # Case 1: remote reorder [A,B,C]->[B,A,C] + local middle insert [A,X,B,C] -> 409 blocks
    member, _, pid, _ = _setup_shared_page(app, owner, "Split Middle", ["A", "B", "C"])
    bo = post(owner, "sync")
    bm = post(member, "sync")
    mp = copy.deepcopy(bm["doc"]["pages"][pid])
    mp["blocks"] = [mp["blocks"][1], mp["blocks"][0], mp["blocks"][2]]
    commit(member, bm, {pid: mp})

    op = copy.deepcopy(bo["doc"]["pages"][pid])
    bx = api.make_block("text", "X")
    op["blocks"] = [op["blocks"][0], bx, op["blocks"][1], op["blocks"][2]]
    err = commit(owner, bo, {pid: op}, status=409)
    assert err["path"] == "blocks"
    assert err["error"] == err["message"]
    assert _block_texts(owner, pid) == ["B", "A", "C"]

    # Case 2: symmetric reverse — remote middle insert [A,X,B,C] + local reorder [B,A,C] -> 409 blocks
    member2, _, pid2, _ = _setup_shared_page(app, owner, "Split Reverse", ["A", "B", "C"])
    bo2 = post(owner, "sync")
    bm2 = post(member2, "sync")
    mp2 = copy.deepcopy(bm2["doc"]["pages"][pid2])
    bx2 = api.make_block("text", "X")
    mp2["blocks"] = [mp2["blocks"][0], bx2, mp2["blocks"][1], mp2["blocks"][2]]
    commit(member2, bm2, {pid2: mp2})

    op2 = copy.deepcopy(bo2["doc"]["pages"][pid2])
    op2["blocks"] = [op2["blocks"][1], op2["blocks"][0], op2["blocks"][2]]
    err2 = commit(owner, bo2, {pid2: op2}, status=409)
    assert err2["path"] == "blocks"
    assert _block_texts(owner, pid2) == ["A", "X", "B", "C"]

    # Case 3: split head anchor — remote [C,A,B] + local head insert [X,A,B,C] -> 409 blocks
    member3, _, pid3, _ = _setup_shared_page(app, owner, "Split Head", ["A", "B", "C"])
    bo3 = post(owner, "sync")
    bm3 = post(member3, "sync")
    mp3 = copy.deepcopy(bm3["doc"]["pages"][pid3])
    mp3["blocks"] = [mp3["blocks"][2], mp3["blocks"][0], mp3["blocks"][1]]
    commit(member3, bm3, {pid3: mp3})

    op3 = copy.deepcopy(bo3["doc"]["pages"][pid3])
    op3["blocks"].insert(0, api.make_block("text", "X"))
    err3 = commit(owner, bo3, {pid3: op3}, status=409)
    assert err3["path"] == "blocks"
    assert _block_texts(owner, pid3) == ["C", "A", "B"]

    # Case 4: split tail anchor — remote [C,A,B] + local tail append [A,B,C,X] -> 409 blocks
    op4 = copy.deepcopy(bo3["doc"]["pages"][pid3])
    op4["blocks"].append(api.make_block("text", "X"))
    err4 = commit(owner, bo3, {pid3: op4}, status=409)
    assert err4["path"] == "blocks"
    assert _block_texts(owner, pid3) == ["C", "A", "B"]

    # Case 5: opposite concurrent reorders -> 409 blocks
    op5 = copy.deepcopy(bo3["doc"]["pages"][pid3])
    op5["blocks"] = [op5["blocks"][1], op5["blocks"][0], op5["blocks"][2]]
    err5 = commit(owner, bo3, {pid3: op5}, status=409)
    assert err5["path"] == "blocks"
    assert _block_texts(owner, pid3) == ["C", "A", "B"]

    # Case 6: database order split anchor -> 409 order, existing rows intact
    member6, member6_id, host_id, _ = _setup_shared_page(app, owner, "DB Split Host", ["Intro"])
    st = post(owner, "sync")
    doc = st["doc"]
    did = api.write_note(doc, "create_database", {"title": "Tasks", "page_id": host_id}, None)["database_id"]
    r1 = api.write_note(doc, "create_record", {"database_id": did, "title": "R1"}, None)["id"]
    r2 = api.write_note(doc, "create_record", {"database_id": did, "title": "R2"}, None)["id"]
    r3 = api.write_note(doc, "create_record", {"database_id": did, "title": "R3"}, None)["id"]
    commit(
        owner,
        st,
        {host_id: doc["pages"][host_id], r1: doc["pages"][r1], r2: doc["pages"][r2], r3: doc["pages"][r3]},
        {did: doc["dbs"][did]},
    )
    post(owner, "grant", page=host_id, target=member6_id, role=4)

    bo6 = post(owner, "sync")
    bm6 = post(member6, "sync")
    mdb = copy.deepcopy(bm6["doc"]["dbs"][did])
    mdb["order"] = [r2, r1, r3]
    commit(member6, bm6, None, {did: mdb})

    odb = copy.deepcopy(bo6["doc"]["dbs"][did])
    r4 = api.make_page("R4", host_id, db=did)
    r4["num"] = 4
    odb["seq"] = 4
    odb["order"] = [r1, r4["id"], r2, r3]
    err6 = commit(owner, bo6, {r4["id"]: r4}, {did: odb}, status=409)
    assert err6["path"] == "order"
    latest_doc = post(owner, "sync")["doc"]
    assert latest_doc["dbs"][did]["order"] == [r2, r1, r3]
    assert r4["id"] not in latest_doc["pages"]


def test_intact_anchor_concurrent_merges_preserve_all_surviving_content(server):
    app, owner, _ = server

    # 1. Intact middle anchor across reorder: base [A,B,C], remote [C,A,B], local [A,X,Y,B,C] -> [C,A,X,Y,B]
    member, _, pid, _ = _setup_shared_page(app, owner, "Intact Middle", ["A", "B", "C"])
    bo = post(owner, "sync")
    bm = post(member, "sync")
    mp = copy.deepcopy(bm["doc"]["pages"][pid])
    mp["blocks"] = [mp["blocks"][2], mp["blocks"][0], mp["blocks"][1]]
    commit(member, bm, {pid: mp})

    op = copy.deepcopy(bo["doc"]["pages"][pid])
    op["blocks"] = [
        op["blocks"][0],
        api.make_block("text", "X"),
        api.make_block("text", "Y"),
        op["blocks"][1],
        op["blocks"][2],
    ]
    commit(owner, bo, {pid: op})
    assert _block_texts(owner, pid) == ["C", "A", "X", "Y", "B"]

    # 2. Intact tail anchor across reorder: base [A,B,C], remote [B,A,C], local [A,B,C,D] -> [B,A,C,D]
    member2, _, pid2, _ = _setup_shared_page(app, owner, "Intact Tail", ["A", "B", "C"])
    bo2 = post(owner, "sync")
    bm2 = post(member2, "sync")
    mp2 = copy.deepcopy(bm2["doc"]["pages"][pid2])
    mp2["blocks"] = [mp2["blocks"][1], mp2["blocks"][0], mp2["blocks"][2]]
    commit(member2, bm2, {pid2: mp2})

    op2 = copy.deepcopy(bo2["doc"]["pages"][pid2])
    op2["blocks"].append(api.make_block("text", "D"))
    commit(owner, bo2, {pid2: op2})
    assert _block_texts(owner, pid2) == ["B", "A", "C", "D"]

    # 3. Intact head anchor across reorder: base [A,B,C], remote [A,C,B], local [H,A,B,C] -> [H,A,C,B]
    member3, _, pid3, _ = _setup_shared_page(app, owner, "Intact Head", ["A", "B", "C"])
    bo3 = post(owner, "sync")
    bm3 = post(member3, "sync")
    mp3 = copy.deepcopy(bm3["doc"]["pages"][pid3])
    mp3["blocks"] = [mp3["blocks"][0], mp3["blocks"][2], mp3["blocks"][1]]
    commit(member3, bm3, {pid3: mp3})

    op3 = copy.deepcopy(bo3["doc"]["pages"][pid3])
    op3["blocks"].insert(0, api.make_block("text", "H"))
    commit(owner, bo3, {pid3: op3})
    assert _block_texts(owner, pid3) == ["H", "A", "C", "B"]

    # 4. Deletion + reorder: base [A,B,C], remote [C,A,B], local deletes B [A,C] -> [C,A]
    member4, _, pid4, _ = _setup_shared_page(app, owner, "Delete Reorder", ["A", "B", "C"])
    bo4 = post(owner, "sync")
    bm4 = post(member4, "sync")
    mp4 = copy.deepcopy(bm4["doc"]["pages"][pid4])
    mp4["blocks"] = [mp4["blocks"][2], mp4["blocks"][0], mp4["blocks"][1]]
    commit(member4, bm4, {pid4: mp4})

    op4 = copy.deepcopy(bo4["doc"]["pages"][pid4])
    op4["blocks"] = [op4["blocks"][0], op4["blocks"][2]]
    commit(owner, bo4, {pid4: op4})
    assert _block_texts(owner, pid4) == ["C", "A"]

    # 5. Deletion + insertion across deleted block: base [A,B,C], remote [A,C], local [A,B,X,C] -> [A,X,C]
    member5, _, pid5, _ = _setup_shared_page(app, owner, "Delete Insert", ["A", "B", "C"])
    bo5 = post(owner, "sync")
    bm5 = post(member5, "sync")
    mp5 = copy.deepcopy(bm5["doc"]["pages"][pid5])
    mp5["blocks"] = [mp5["blocks"][0], mp5["blocks"][2]]
    commit(member5, bm5, {pid5: mp5})

    op5 = copy.deepcopy(bo5["doc"]["pages"][pid5])
    op5["blocks"] = [op5["blocks"][0], op5["blocks"][1], api.make_block("text", "X"), op5["blocks"][2]]
    commit(owner, bo5, {pid5: op5})
    assert _block_texts(owner, pid5) == ["A", "X", "C"]

    # 6. Reorder + independent content edit: base [A,B,C], remote [B,A,C], local edits A -> [B, A-edited, C]
    member6, _, pid6, _ = _setup_shared_page(app, owner, "Reorder Edit", ["A", "B", "C"])
    bo6 = post(owner, "sync")
    bm6 = post(member6, "sync")
    mp6 = copy.deepcopy(bm6["doc"]["pages"][pid6])
    mp6["blocks"] = [mp6["blocks"][1], mp6["blocks"][0], mp6["blocks"][2]]
    commit(member6, bm6, {pid6: mp6})

    op6 = copy.deepcopy(bo6["doc"]["pages"][pid6])
    op6["blocks"][0]["html"] = "A-edited"
    commit(owner, bo6, {pid6: op6})
    assert _block_texts(owner, pid6) == ["B", "A-edited", "C"]

    # 7. Both delete sole base block and insert distinct blocks -> both survive in deterministic order [Y, X]
    member7, _, pid7, _ = _setup_shared_page(app, owner, "Replace All", ["A"])
    bo7 = post(owner, "sync")
    bm7 = post(member7, "sync")
    mp7 = copy.deepcopy(bm7["doc"]["pages"][pid7])
    mp7["blocks"] = [api.make_block("text", "Y")]
    commit(member7, bm7, {pid7: mp7})

    op7 = copy.deepcopy(bo7["doc"]["pages"][pid7])
    op7["blocks"] = [api.make_block("text", "X")]
    commit(owner, bo7, {pid7: op7})
    assert _block_texts(owner, pid7) == ["Y", "X"]


def test_same_slot_concurrent_insertions_deterministic_order(server):
    app, owner, _ = server

    # 1. Head insert: base [A], member commits [Y,A], owner commits [X,A] -> [Y,X,A]
    m1, _, p1, _ = _setup_shared_page(app, owner, "Tie Head", ["A"])
    bo, bm = post(owner, "sync"), post(m1, "sync")
    mp = copy.deepcopy(bm["doc"]["pages"][p1])
    mp["blocks"].insert(0, api.make_block("text", "Y"))
    commit(m1, bm, {p1: mp})
    op = copy.deepcopy(bo["doc"]["pages"][p1])
    op["blocks"].insert(0, api.make_block("text", "X"))
    commit(owner, bo, {p1: op})
    assert _block_texts(owner, p1) == ["Y", "X", "A"]

    # 2. Middle insert: base [A,B], member commits [A,Y,B], owner commits [A,X,B] -> [A,Y,X,B]
    m2, _, p2, _ = _setup_shared_page(app, owner, "Tie Middle", ["A", "B"])
    bo, bm = post(owner, "sync"), post(m2, "sync")
    mp = copy.deepcopy(bm["doc"]["pages"][p2])
    mp["blocks"].insert(1, api.make_block("text", "Y"))
    commit(m2, bm, {p2: mp})
    op = copy.deepcopy(bo["doc"]["pages"][p2])
    op["blocks"].insert(1, api.make_block("text", "X"))
    commit(owner, bo, {p2: op})
    assert _block_texts(owner, p2) == ["A", "Y", "X", "B"]

    # 3. Tail append: base [A], member commits [A,Y], owner commits [A,X] -> [A,Y,X]
    m3, _, p3, _ = _setup_shared_page(app, owner, "Tie Tail", ["A"])
    bo, bm = post(owner, "sync"), post(m3, "sync")
    mp = copy.deepcopy(bm["doc"]["pages"][p3])
    mp["blocks"].append(api.make_block("text", "Y"))
    commit(m3, bm, {p3: mp})
    op = copy.deepcopy(bo["doc"]["pages"][p3])
    op["blocks"].append(api.make_block("text", "X"))
    commit(owner, bo, {p3: op})
    assert _block_texts(owner, p3) == ["A", "Y", "X"]

    # 4. Contiguous multi-block runs in same slot: [A,Y1,Y2,B] + [A,X1,X2,B] -> [A,Y1,Y2,X1,X2,B]
    m4, _, p4, _ = _setup_shared_page(app, owner, "Tie Multi", ["A", "B"])
    bo, bm = post(owner, "sync"), post(m4, "sync")
    mp = copy.deepcopy(bm["doc"]["pages"][p4])
    mp["blocks"] = [mp["blocks"][0], api.make_block("text", "Y1"), api.make_block("text", "Y2"), mp["blocks"][1]]
    commit(m4, bm, {p4: mp})
    op = copy.deepcopy(bo["doc"]["pages"][p4])
    op["blocks"] = [op["blocks"][0], api.make_block("text", "X1"), api.make_block("text", "X2"), op["blocks"][1]]
    commit(owner, bo, {p4: op})
    assert _block_texts(owner, p4) == ["A", "Y1", "Y2", "X1", "X2", "B"]

    # 5. Local reorder + same-slot insert in intact slot: base [A,B,C], remote [A,Y,B,C], local [C,A,X,B] -> [C,A,Y,X,B]
    m5, _, p5, _ = _setup_shared_page(app, owner, "Tie Reorder Intact", ["A", "B", "C"])
    bo, bm = post(owner, "sync"), post(m5, "sync")
    mp = copy.deepcopy(bm["doc"]["pages"][p5])
    mp["blocks"] = [mp["blocks"][0], api.make_block("text", "Y"), mp["blocks"][1], mp["blocks"][2]]
    commit(m5, bm, {p5: mp})
    op = copy.deepcopy(bo["doc"]["pages"][p5])
    op["blocks"] = [op["blocks"][2], op["blocks"][0], api.make_block("text", "X"), op["blocks"][1]]
    commit(owner, bo, {p5: op})
    assert _block_texts(owner, p5) == ["C", "A", "Y", "X", "B"]

    # 6. Concurrent DB record appends preserve theirs-before-mine order and unique sequential num
    m6, m6_id, host_id, _ = _setup_shared_page(app, owner, "DB Tie Host", ["Intro"])
    st = post(owner, "sync")
    doc = st["doc"]
    did = api.write_note(doc, "create_database", {"title": "Rows", "page_id": host_id}, None)["database_id"]
    r1 = api.write_note(doc, "create_record", {"database_id": did, "title": "R1"}, None)["id"]
    commit(owner, st, {host_id: doc["pages"][host_id], r1: doc["pages"][r1]}, {did: doc["dbs"][did]})
    post(owner, "grant", page=host_id, target=m6_id, role=4)

    bo6, bm6 = post(owner, "sync"), post(m6, "sync")
    mdb = copy.deepcopy(bm6["doc"]["dbs"][did])
    r_member = api.make_page("R-member", host_id, db=did)
    r_member["num"] = 2
    mdb["seq"] = 2
    mdb["order"].append(r_member["id"])
    commit(m6, bm6, {r_member["id"]: r_member}, {did: mdb})

    odb = copy.deepcopy(bo6["doc"]["dbs"][did])
    r_owner = api.make_page("R-owner", host_id, db=did)
    r_owner["num"] = 2
    odb["seq"] = 2
    odb["order"].append(r_owner["id"])
    commit(owner, bo6, {r_owner["id"]: r_owner}, {did: odb})

    final_doc = post(owner, "sync")["doc"]
    assert final_doc["dbs"][did]["order"] == [r1, r_member["id"], r_owner["id"]]
    assert final_doc["pages"][r_member["id"]]["num"] != final_doc["pages"][r_owner["id"]]["num"]


def test_conflict_path_alignment_props_title_and_block(server):
    app, owner, _ = server
    member, member_id, host_id, _ = _setup_shared_page(app, owner, "Conflict Path Host", ["Seed"])

    # Create a database with a custom text column col_tag and one record with 3 blocks
    st = post(owner, "sync")
    col_id = "col_tag"
    did = api.new_id()
    db_obj = {
        "id": did,
        "page": host_id,
        "title": "Path DB",
        "order": [],
        "seq": 1,
        "templates": [],
        "columns": [
            {"id": "title", "type": "title", "name": "名称", "width": 200, "options": []},
            {"id": col_id, "type": "text", "name": "标签", "width": 150, "options": []},
        ],
    }
    b_html = api.make_block("text", "base-body")
    b_depth = api.make_block("text", "Depth target", depth=0)
    b_del = api.make_block("text", "Delete target")
    rec = api.make_page("base-title", host_id, db=did)
    rec["num"] = 1
    rec["props"] = {col_id: "base"}
    rec["blocks"] = [b_html, b_depth, b_del]
    db_obj["order"].append(rec["id"])
    host = copy.deepcopy(st["doc"]["pages"][host_id])
    host["blocks"].append(
        api.make_block(
            "database",
            db=did,
            views=[
                {
                    "id": api.new_id(),
                    "name": "表格",
                    "layout": "table",
                    "filters": [],
                    "sorts": [],
                    "hidden": [],
                    "widths": {},
                    "wrap": {},
                    "calc": {},
                }
            ],
        )
    )
    commit(owner, st, {host_id: host, rec["id"]: rec}, {did: db_obj})
    post(owner, "grant", page=host_id, target=member_id, role=4)
    rid = rec["id"]

    # 1. props.<col_id> conflict
    bo, bm = post(owner, "sync"), post(member, "sync")
    mr = copy.deepcopy(bm["doc"]["pages"][rid])
    mr["props"][col_id] = "member-val"
    commit(member, bm, {rid: mr})

    or_ = copy.deepcopy(bo["doc"]["pages"][rid])
    or_["props"][col_id] = "owner-val"
    err_props = commit(owner, bo, {rid: or_}, status=409)
    assert err_props["path"] == f"props.{col_id}"
    assert err_props["error"] == err_props["message"]
    assert post(owner, "sync")["doc"]["pages"][rid]["props"][col_id] == "member-val"

    # 2. title overlapping conflict
    bo, bm = post(owner, "sync"), post(member, "sync")
    mr = copy.deepcopy(bm["doc"]["pages"][rid])
    mr["title"] = "tomorrow-title"
    commit(member, bm, {rid: mr})

    or_ = copy.deepcopy(bo["doc"]["pages"][rid])
    or_["title"] = "yesterday-title"
    err_title = commit(owner, bo, {rid: or_}, status=409)
    assert err_title["path"] == "title"
    assert err_title["error"] == err_title["message"]
    assert post(owner, "sync")["doc"]["pages"][rid]["title"] == "tomorrow-title"

    # 3. block html overlapping conflict -> blocks.items.<bid>.html
    bo, bm = post(owner, "sync"), post(member, "sync")
    mr = copy.deepcopy(bm["doc"]["pages"][rid])
    mr["blocks"][0]["html"] = "tomorrow"
    commit(member, bm, {rid: mr})

    or_ = copy.deepcopy(bo["doc"]["pages"][rid])
    or_["blocks"][0]["html"] = "yesterday"
    err_html = commit(owner, bo, {rid: or_}, status=409)
    assert err_html["path"] == f"blocks.items.{b_html['id']}.html"
    assert err_html["error"] == err_html["message"]
    assert post(owner, "sync")["doc"]["pages"][rid]["blocks"][0]["html"] == "tomorrow"

    # 4. block scalar field conflict -> blocks.items.<bid>.depth
    bo, bm = post(owner, "sync"), post(member, "sync")
    mr = copy.deepcopy(bm["doc"]["pages"][rid])
    mr["blocks"][1]["depth"] = 1
    commit(member, bm, {rid: mr})

    or_ = copy.deepcopy(bo["doc"]["pages"][rid])
    or_["blocks"][1]["depth"] = 2
    err_field = commit(owner, bo, {rid: or_}, status=409)
    assert err_field["path"] == f"blocks.items.{b_depth['id']}.depth"
    assert err_field["error"] == err_field["message"]
    assert post(owner, "sync")["doc"]["pages"][rid]["blocks"][1]["depth"] == 1

    # 5a. block delete-vs-edit conflict (remote edited, local deleted) -> blocks.items.<bid>
    bo, bm = post(owner, "sync"), post(member, "sync")
    mr = copy.deepcopy(bm["doc"]["pages"][rid])
    mr["blocks"][2]["html"] = "Member edited"
    commit(member, bm, {rid: mr})

    or_ = copy.deepcopy(bo["doc"]["pages"][rid])
    or_["blocks"] = or_["blocks"][:2]
    err_del = commit(owner, bo, {rid: or_}, status=409)
    assert err_del["path"] == f"blocks.items.{b_del['id']}"
    assert _block_ids(owner, rid) == [b_html["id"], b_depth["id"], b_del["id"]]
    assert post(owner, "sync")["doc"]["pages"][rid]["blocks"][2]["html"] == "Member edited"

    # 5b. block edit-vs-delete conflict (remote deleted, local edited) -> blocks.items.<bid>
    bo, bm = post(owner, "sync"), post(member, "sync")
    mr = copy.deepcopy(bm["doc"]["pages"][rid])
    mr["blocks"] = mr["blocks"][:2]
    commit(member, bm, {rid: mr})

    or_ = copy.deepcopy(bo["doc"]["pages"][rid])
    or_["blocks"][2]["html"] = "Owner edited deleted block"
    err_edit_del = commit(owner, bo, {rid: or_}, status=409)
    assert err_edit_del["path"] == f"blocks.items.{b_del['id']}"
    assert _block_ids(owner, rid) == [b_html["id"], b_depth["id"]]

    # 6. database column item field conflict -> columns.items.<col_id>.name
    bo, bm = post(owner, "sync"), post(member, "sync")
    mdb = copy.deepcopy(bm["doc"]["dbs"][did])
    mdb["columns"][1]["name"] = "成员标签"
    commit(member, bm, None, {did: mdb})

    odb = copy.deepcopy(bo["doc"]["dbs"][did])
    odb["columns"][1]["name"] = "作者标签"
    err_col = commit(owner, bo, None, {did: odb}, status=409)
    assert err_col["path"] == f"columns.items.{col_id}.name"
    assert post(owner, "sync")["doc"]["dbs"][did]["columns"][1]["name"] == "成员标签"

    # 7. Normal independent concurrent edits still auto-merge cleanly with 200
    bo, bm = post(owner, "sync"), post(member, "sync")
    mr = copy.deepcopy(bm["doc"]["pages"][rid])
    mr["props"][col_id] = "merged-tag"
    mr["blocks"][0]["html"] = "🌱" + mr["blocks"][0]["html"]
    commit(member, bm, {rid: mr})

    or_ = copy.deepcopy(bo["doc"]["pages"][rid])
    or_["title"] = or_["title"] + " v2"
    or_["blocks"][0]["html"] = or_["blocks"][0]["html"] + "🍐"
    commit(owner, bo, {rid: or_})

    merged = post(owner, "sync")["doc"]["pages"][rid]
    assert merged["props"][col_id] == "merged-tag"
    assert merged["title"] == "tomorrow-title v2"
    assert merged["blocks"][0]["html"] == "🌱tomorrow🍐"
