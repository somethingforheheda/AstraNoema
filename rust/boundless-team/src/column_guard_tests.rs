//! Synthetic column changes in an isolated team workspace.
//! - Protected & trashed record residual-value prevention on source DB column delete / type / target / option changes
//! - Legacy zombie column-ID re-add defense
//! - Non-blocking third-party (invisible & visible read-only) host view filter compatibility (including OR)
//! - Full regressions: normal delete, same-tx cleanup, rename, undo, restore, concurrent race, and ACLs
use crate::{
    auth::account,
    common::*,
    projection::{project_db, project_page},
    scope::Scope,
    sharing,
    site::Site,
    store::{history, persist, save},
};

struct TempSite(PathBuf);
impl Drop for TempSite {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn setup() -> (TempSite, Site, crate::site::Lease) {
    let root = std::env::temp_dir().join(format!("bnt-column-{}", uid()));
    let site = Site::open(root.clone(), String::new(), true).unwrap();
    let db = site.db().unwrap();
    db.execute_batch(
        "INSERT INTO users(id,username,name,kind) VALUES
         ('owner','u_owner','Owner','owner'),
         ('editor','u_editor','Editor','member'),
         ('peer','u_peer','Peer','member'),
         ('viewer','u_viewer','Viewer','member'),
         ('commenter','u_commenter','Commenter','member'),
         ('receditor','u_rec','RecEditor','member');",
    )
    .unwrap();
    (TempSite(root), site, db)
}

fn scope_of<'a>(site: &'a Site, db: &'a Db, user: &str) -> Scope<'a> {
    Scope::new(site, db, account(db, user).unwrap()).unwrap()
}

fn make_page(id: &str, title: &str, parent: Option<&str>, blocks: J) -> J {
    json!({
        "id": id,
        "title": title,
        "parent": parent,
        "blocks": blocks,
        "props": {},
        "created": 1000,
        "updated": 1000
    })
}

fn make_record(id: &str, title: &str, parent: &str, dbid: &str, num: i64, props: J) -> J {
    json!({
        "id": id,
        "title": title,
        "parent": parent,
        "db": dbid,
        "num": num,
        "blocks": [],
        "props": props,
        "created": 1000,
        "updated": 1000
    })
}

fn make_view(id: &str, logic: &str, filters: J) -> J {
    json!({
        "id": id,
        "name": "视图",
        "layout": "table",
        "logic": logic,
        "filters": filters,
        "sorts": [],
        "hidden": [],
        "widths": {},
        "wrap": {},
        "calc": {}
    })
}

fn assert_no_leak(err: &Problem, secrets: &[&str]) {
    let body = dump(&err.1);
    for secret in secrets {
        assert!(
            !body.contains(secret),
            "error payload leaked sensitive token `{secret}`: {body}"
        );
    }
}

fn seed_workspace(db: &Db) -> Result<()> {
    let rev = event(db, "owner", "seed")?;
    let cols = json!([
        {"id": "title", "type": "title", "name": "名称", "width": 280, "options": []},
        {"id": "c_level", "type": "select", "name": "可见级别", "width": 150, "options": [
            {"name": "公开", "color": "green"},
            {"name": "内部", "color": "red"},
            {"name": "未使用选项", "color": "gray"}
        ]},
        {"id": "c_pub", "type": "select", "name": "特许标记", "width": 150, "options": [
            {"name": "特许", "color": "blue"},
            {"name": "无", "color": "gray"}
        ]},
        {"id": "c_flag", "type": "check", "name": "已审批", "width": 110, "options": []},
        {"id": "c_secret", "type": "text", "name": "机密备注", "width": 200, "options": []},
        {"id": "c_zero", "type": "number", "name": "配额", "width": 135, "options": []},
        {"id": "c_unused", "type": "text", "name": "备用列", "width": 180, "options": []},
        {"id": "c_person", "type": "person", "name": "责任人", "width": 150, "options": []},
        {"id": "c_rel", "type": "relation", "name": "关联任务", "width": 180, "options": [], "target": "db_target_a"}
    ]);
    let src_block = json!({
        "id": "b_src",
        "type": "database",
        "db": "db_src",
        "views": [make_view("v_src", "and", json!([]))]
    });
    persist(
        db,
        "pages",
        "p_src",
        &make_page("p_src", "源库主页", None, json!([src_block])),
        rev,
        "owner",
    )?;
    // Target DBs A and B for relation tests
    let row_a_vis = make_record(
        "row_a_vis",
        "公开目标A",
        "p_target_a",
        "db_target_a",
        1,
        json!({}),
    );
    let row_a_hid = make_record(
        "row_a_hid",
        "隐藏目标A",
        "p_target_a",
        "db_target_a",
        2,
        json!({}),
    );
    for (pid, did, title, order, seq) in [
        (
            "p_target_a",
            "db_target_a",
            "目标库A",
            json!(["row_a_vis", "row_a_hid"]),
            2,
        ),
        ("p_target_b", "db_target_b", "目标库B", json!([]), 0),
    ] {
        let blk = json!({"id": format!("b_{did}"), "type": "database", "db": did, "views": [make_view(&format!("v_{did}"), "and", json!([]))]});
        persist(
            db,
            "pages",
            pid,
            &make_page(pid, title, None, json!([blk])),
            rev,
            "owner",
        )?;
        let d = json!({
            "id": did,
            "page": pid,
            "title": title,
            "columns": [{"id": "title", "type": "title", "name": "名称", "width": 280, "options": []}],
            "order": order,
            "seq": seq,
            "templates": []
        });
        persist(db, "dbs", did, &d, rev, "owner")?;
    }
    persist(db, "pages", "row_a_vis", &row_a_vis, rev, "owner")?;
    persist(db, "pages", "row_a_hid", &row_a_hid, rev, "owner")?;
    db.execute("UPDATE pages SET inherit=0 WHERE id='row_a_hid'", [])?;

    let r_pub = make_record(
        "r_pub",
        "公开条目",
        "p_src",
        "db_src",
        1,
        json!({
            "c_level": "公开",
            "c_pub": "无",
            "c_flag": true,
            "c_secret": "可见文本",
            "c_zero": 10,
            "c_unused": "临时草稿",
            "c_person": ["owner"],
            "c_rel": ["row_a_vis"]
        }),
    );
    let r_int = make_record(
        "r_int",
        "内部条目",
        "p_src",
        "db_src",
        2,
        json!({
            "c_level": "内部",
            "c_pub": "无",
            "c_flag": false,
            "c_secret": "内部文本",
            "c_zero": 20,
            "c_person": ["owner"],
            "c_rel": ["row_a_vis"]
        }),
    );
    persist(db, "pages", "r_pub", &r_pub, rev, "owner")?;
    persist(db, "pages", "r_int", &r_int, rev, "owner")?;
    let db_obj = json!({
        "id": "db_src",
        "page": "p_src",
        "title": "源数据库",
        "columns": cols,
        "order": ["r_pub", "r_int"],
        "seq": 2,
        "templates": []
    });
    persist(db, "dbs", "db_src", &db_obj, rev, "owner")?;
    db.execute("INSERT INTO acl VALUES('p_src','peer',1)", [])?;
    db.execute("INSERT INTO acl VALUES('p_src','editor',4)", [])?;
    db.execute("INSERT INTO acl VALUES('p_src','viewer',1)", [])?;
    db.execute("INSERT INTO acl VALUES('p_src','commenter',2)", [])?;
    db.execute("INSERT INTO acl VALUES('p_src','receditor',3)", [])?;
    db.execute("INSERT INTO acl VALUES('p_target_a','editor',4)", [])?;
    db.execute("INSERT INTO acl VALUES('p_target_b','editor',4)", [])?;
    bump(db)?;
    Ok(())
}

#[test]
fn third_party_invisible_and_readonly_view_filters_do_not_block_source_column_mutations() {
    let (_tmp, site, mut db) = setup();
    tx(&mut db, true, seed_workspace).unwrap();

    // Peer creates:
    // 1) p_hidden (role=0 for owner): linked views with AND, OR, nested group, and negative/unary filters
    // 2) p_ro_shared (shared back to owner as role=1 read-only): linked view with OR filter
    tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "peer");
        let p_hidden = make_page(
            "p_hidden",
            "第三方私有看板标题",
            None,
            json!([{
                "id": "b_hidden_linked",
                "type": "database",
                "db": "db_src",
                "linked": true,
                "views": [
                    make_view("v_and", "and", json!([{"col": "c_level", "op": "eq", "value": "公开"}])),
                    make_view("v_or", "or", json!([
                        {"col": "c_level", "op": "eq", "value": "公开"},
                        {"col": "c_pub", "op": "eq", "value": "特许"}
                    ])),
                    make_view("v_nested", "and", json!([
                        {"logic": "or", "filters": [
                            {"col": "c_level", "op": "neq", "value": "内部"},
                            {"col": "c_pub", "op": "excludes", "value": "无"}
                        ]},
                        {"col": "c_flag", "op": "checked"},
                        {"col": "c_secret", "op": "empty"}
                    ]))
                ]
            }]),
        );
        let p_ro_shared = make_page(
            "p_ro_shared",
            "第三方只读共享页",
            None,
            json!([{
                "id": "b_ro_linked",
                "type": "database",
                "db": "db_src",
                "linked": true,
                "views": [make_view("v_ro_or", "or", json!([
                    {"col": "c_level", "op": "eq", "value": "公开"},
                    {"col": "c_pub", "op": "eq", "value": "特许"}
                ]))]
            }]),
        );
        save(
            &s,
            &json!({
                "delta": {"pages": {"p_hidden": p_hidden, "p_ro_shared": p_ro_shared}},
                "versions": {"pages": {}, "dbs": {}}
            }),
            false,
        )?;
        db.execute("INSERT INTO acl VALUES('p_ro_shared','owner',1)", [])?;
        bump(db)?;
        Ok(())
    })
    .unwrap();

    let (hidden_before, hidden_rev, ro_before, ro_rev) = tx(&mut db, false, |db| {
        let s = scope_of(&site, db, "owner");
        assert_eq!(s.role("p_hidden"), 0);
        assert_eq!(s.role("p_ro_shared"), VIEW);
        Ok((
            raw(db, "pages", "p_hidden")?,
            s.cat.page_rev("p_hidden").unwrap(),
            raw(db, "pages", "p_ro_shared")?,
            s.cat.page_rev("p_ro_shared").unwrap(),
        ))
    })
    .unwrap();

    // The owner may delete c_level when the transaction cleans up its source records.
    tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "owner");
        let mut d = raw(db, "dbs", "db_src")?;
        d["columns"].list_mut()?.retain(|c| c["id"] != "c_level");
        let mut r1 = raw(db, "pages", "r_pub")?;
        r1["props"].drop_key("c_level");
        let mut r2 = raw(db, "pages", "r_int")?;
        r2["props"].drop_key("c_level");
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}, "pages": {"r_pub": r1, "r_int": r2}},
                "versions": {
                    "dbs": {"db_src": s.cat.dbs["db_src"].rev},
                    "pages": {
                        "r_pub": s.cat.page_rev("r_pub").unwrap(),
                        "r_int": s.cat.page_rev("r_int").unwrap()
                    }
                }
            }),
            false,
        )?;
        Ok(())
    })
    .unwrap();

    // Third-party pages were NEVER rewritten and visibility never expanded!
    tx(&mut db, false, |db| {
        let s = scope_of(&site, db, "owner");
        assert_eq!(s.role("p_hidden"), 0);
        assert_eq!(s.role("p_ro_shared"), VIEW);
        assert_eq!(raw(db, "pages", "p_hidden")?, hidden_before);
        assert_eq!(s.cat.page_rev("p_hidden").unwrap(), hidden_rev);
        assert_eq!(raw(db, "pages", "p_ro_shared")?, ro_before);
        assert_eq!(s.cat.page_rev("p_ro_shared").unwrap(), ro_rev);
        Ok(())
    })
    .unwrap();

    // Owner still cannot modify p_ro_shared (403)
    let ro_edit_err = tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "owner");
        let mut p_ro = project_page(&s, raw(db, "pages", "p_ro_shared")?)?;
        p_ro["blocks"][0]["views"][0]["filters"] = json!([]);
        save(
            &s,
            &json!({
                "delta": {"pages": {"p_ro_shared": p_ro}},
                "versions": {"pages": {"p_ro_shared": s.cat.page_rev("p_ro_shared").unwrap()}, "dbs": {}}
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(ro_edit_err.0, 403);

    // Owner changes c_pub type (select -> text) while p_hidden & p_ro_shared filter on c_pub -> MUST SUCCEED
    tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "owner");
        let mut d = raw(db, "dbs", "db_src")?;
        for c in d["columns"].list_mut()? {
            if c["id"] == "c_pub" {
                c["type"] = "text".into();
                c["options"] = json!([]);
            }
        }
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}},
                "versions": {"dbs": {"db_src": s.cat.dbs["db_src"].rev}, "pages": {}}
            }),
            false,
        )?;
        assert_eq!(raw(db, "pages", "p_hidden")?, hidden_before);
        assert_eq!(raw(db, "pages", "p_ro_shared")?, ro_before);
        Ok(())
    })
    .unwrap();
}

#[test]
fn delete_column_rejects_when_trashed_or_hidden_record_holds_value_without_leaking() {
    let (_tmp, site, mut db) = setup();
    tx(&mut db, true, seed_workspace).unwrap();

    // Add:
    // 1) r_trashed (owned by owner, trashed -> role=0 for editor) holding c_secret
    // 2) r_uninherited (owned by peer, inherit=0 -> role=0 even for owner!) holding c_secret
    // 3) r_rel_hidden_only (visible to editor, but c_rel points ONLY to hidden target row_a_hid!)
    tx(&mut db, true, |db| {
        let rev = event(db, "owner", "add_protected_rows")?;
        let mut r_trashed = make_record(
            "r_trashed",
            "回收站保密标题",
            "p_src",
            "db_src",
            3,
            json!({"c_secret": "回收站机密残值"}),
        );
        r_trashed["trash"] = 8888.into();
        let r_uninherited = make_record(
            "r_uninherited",
            "断继承私有行标题",
            "p_src",
            "db_src",
            4,
            json!({"c_secret": "私有行绝密残值"}),
        );
        let r_rel_hidden_only = make_record(
            "r_rel_hidden_only",
            "隐藏关联目标行",
            "p_src",
            "db_src",
            5,
            json!({"c_rel": ["row_a_hid"]}),
        );
        persist(db, "pages", "r_trashed", &r_trashed, rev, "owner")?;
        persist(db, "pages", "r_uninherited", &r_uninherited, rev, "peer")?;
        db.execute("UPDATE pages SET inherit=0 WHERE id='r_uninherited'", [])?;
        persist(
            db,
            "pages",
            "r_rel_hidden_only",
            &r_rel_hidden_only,
            rev,
            "owner",
        )?;
        let mut d = raw(db, "dbs", "db_src")?;
        d["order"].list_mut()?.extend([
            json!("r_trashed"),
            json!("r_uninherited"),
            json!("r_rel_hidden_only"),
        ]);
        d["seq"] = 5.into();
        persist(db, "dbs", "db_src", &d, rev, "owner")?;
        bump(db)?;
        Ok(())
    })
    .unwrap();

    // Editor cannot see r_trashed or r_uninherited -> deleting c_secret MUST fail with 409 & zero leak
    let err_editor = tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "editor");
        assert_eq!(s.role("r_trashed"), 0);
        assert_eq!(s.role("r_uninherited"), 0);
        let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
        d["columns"].list_mut()?.retain(|c| c["id"] != "c_secret");
        let mut r1 = project_page(&s, raw(db, "pages", "r_pub")?)?;
        r1["props"].drop_key("c_secret");
        let mut r2 = project_page(&s, raw(db, "pages", "r_int")?)?;
        r2["props"].drop_key("c_secret");
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}, "pages": {"r_pub": r1, "r_int": r2}},
                "versions": {
                    "dbs": {"db_src": s.cat.dbs["db_src"].rev},
                    "pages": {
                        "r_pub": s.cat.page_rev("r_pub").unwrap(),
                        "r_int": s.cat.page_rev("r_int").unwrap()
                    }
                }
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(err_editor.0, 409);
    assert_no_leak(
        &err_editor,
        &[
            "r_trashed",
            "回收站保密标题",
            "回收站机密残值",
            "r_uninherited",
            "断继承私有行标题",
            "私有行绝密残值",
        ],
    );

    // Owner cleans r_pub, r_int, AND r_trashed, but CANNOT see r_uninherited -> STILL 409 & zero leak!
    let err_owner = tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "owner");
        assert_eq!(s.role("r_trashed"), FULL);
        assert_eq!(s.role("r_uninherited"), 0);
        let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
        d["columns"].list_mut()?.retain(|c| c["id"] != "c_secret");
        let mut r1 = project_page(&s, raw(db, "pages", "r_pub")?)?;
        r1["props"].drop_key("c_secret");
        let mut r2 = project_page(&s, raw(db, "pages", "r_int")?)?;
        r2["props"].drop_key("c_secret");
        let mut r3 = project_page(&s, raw(db, "pages", "r_trashed")?)?;
        r3["props"].drop_key("c_secret");
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}, "pages": {"r_pub": r1, "r_int": r2, "r_trashed": r3}},
                "versions": {
                    "dbs": {"db_src": s.cat.dbs["db_src"].rev},
                    "pages": {
                        "r_pub": s.cat.page_rev("r_pub").unwrap(),
                        "r_int": s.cat.page_rev("r_int").unwrap(),
                        "r_trashed": s.cat.page_rev("r_trashed").unwrap()
                    }
                }
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(err_owner.0, 409);
    assert_no_leak(
        &err_owner,
        &["r_uninherited", "断继承私有行标题", "私有行绝密残值"],
    );

    // Editor deletes c_rel: r_rel_hidden_only appears empty to editor (only points to hidden row_a_hid) -> MUST 409!
    let err_rel = tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "editor");
        assert_eq!(s.role("row_a_hid"), 0);
        let proj_rel = project_page(&s, raw(db, "pages", "r_rel_hidden_only")?)?;
        assert_eq!(proj_rel["props"]["c_rel"], json!([]));
        let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
        d["columns"].list_mut()?.retain(|c| c["id"] != "c_rel");
        let mut r1 = project_page(&s, raw(db, "pages", "r_pub")?)?;
        r1["props"].drop_key("c_rel");
        let mut r2 = project_page(&s, raw(db, "pages", "r_int")?)?;
        r2["props"].drop_key("c_rel");
        let mut r5 = proj_rel;
        r5["props"].drop_key("c_rel");
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}, "pages": {"r_pub": r1, "r_int": r2, "r_rel_hidden_only": r5}},
                "versions": {
                    "dbs": {"db_src": s.cat.dbs["db_src"].rev},
                    "pages": {
                        "r_pub": s.cat.page_rev("r_pub").unwrap(),
                        "r_int": s.cat.page_rev("r_int").unwrap(),
                        "r_rel_hidden_only": s.cat.page_rev("r_rel_hidden_only").unwrap()
                    }
                }
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(err_rel.0, 409);
    assert_no_leak(&err_rel, &["row_a_hid", "隐藏目标A"]);

    // Original data on all protected records remains untouched
    tx(&mut db, false, |db| {
        assert_eq!(
            raw(db, "pages", "r_trashed")?["props"]["c_secret"],
            "回收站机密残值"
        );
        assert_eq!(
            raw(db, "pages", "r_uninherited")?["props"]["c_secret"],
            "私有行绝密残值"
        );
        assert_eq!(
            raw(db, "pages", "r_rel_hidden_only")?["props"]["c_rel"],
            json!(["row_a_hid"])
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn delete_column_rejects_locked_record_value_and_allows_when_protected_records_are_empty() {
    let (_tmp, site, mut db) = setup();
    tx(&mut db, true, seed_workspace).unwrap();

    // Add locked record with c_secret="锁定机密残值", c_zero=0 (numeric zero!), c_flag=false (default), and NO c_unused
    tx(&mut db, true, |db| {
        let rev = event(db, "owner", "add_locked_and_empty_trashed")?;
        let mut r_locked = make_record(
            "r_locked",
            "锁定保密行",
            "p_src",
            "db_src",
            3,
            json!({"c_secret": "锁定机密残值", "c_zero": 0, "c_flag": false}),
        );
        r_locked["locked"] = true.into();
        let mut r_trashed_empty = make_record(
            "r_trashed_empty",
            "回收站空列行",
            "p_src",
            "db_src",
            4,
            json!({"c_secret": "另一残值"}),
        );
        r_trashed_empty["trash"] = 7777.into();
        persist(db, "pages", "r_locked", &r_locked, rev, "owner")?;
        persist(
            db,
            "pages",
            "r_trashed_empty",
            &r_trashed_empty,
            rev,
            "owner",
        )?;
        let mut d = raw(db, "dbs", "db_src")?;
        d["order"]
            .list_mut()?
            .extend([json!("r_locked"), json!("r_trashed_empty")]);
        d["seq"] = 4.into();
        persist(db, "dbs", "db_src", &d, rev, "owner")?;
        bump(db)?;
        Ok(())
    })
    .unwrap();

    // 1. Editor trying to write r_locked directly -> 403
    let err_write_locked = tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "editor");
        let mut rl = project_page(&s, raw(db, "pages", "r_locked")?)?;
        rl["props"].drop_key("c_secret");
        save(
            &s,
            &json!({
                "delta": {"pages": {"r_locked": rl}},
                "versions": {"pages": {"r_locked": s.cat.page_rev("r_locked").unwrap()}, "dbs": {}}
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(err_write_locked.0, 403);

    // 2. Editor deleting c_secret omitting r_locked -> 409 & zero leak
    let err_secret = tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "editor");
        let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
        d["columns"].list_mut()?.retain(|c| c["id"] != "c_secret");
        let mut r1 = project_page(&s, raw(db, "pages", "r_pub")?)?;
        r1["props"].drop_key("c_secret");
        let mut r2 = project_page(&s, raw(db, "pages", "r_int")?)?;
        r2["props"].drop_key("c_secret");
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}, "pages": {"r_pub": r1, "r_int": r2}},
                "versions": {
                    "dbs": {"db_src": s.cat.dbs["db_src"].rev},
                    "pages": {
                        "r_pub": s.cat.page_rev("r_pub").unwrap(),
                        "r_int": s.cat.page_rev("r_int").unwrap()
                    }
                }
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(err_secret.0, 409);
    assert_no_leak(&err_secret, &["r_locked", "锁定保密行", "锁定机密残值"]);

    // 3. Numeric 0 on r_locked IS a real value -> deleting c_zero MUST fail with 409!
    let err_zero = tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "editor");
        let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
        d["columns"].list_mut()?.retain(|c| c["id"] != "c_zero");
        let mut r1 = project_page(&s, raw(db, "pages", "r_pub")?)?;
        r1["props"].drop_key("c_zero");
        let mut r2 = project_page(&s, raw(db, "pages", "r_int")?)?;
        r2["props"].drop_key("c_zero");
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}, "pages": {"r_pub": r1, "r_int": r2}},
                "versions": {
                    "dbs": {"db_src": s.cat.dbs["db_src"].rev},
                    "pages": {
                        "r_pub": s.cat.page_rev("r_pub").unwrap(),
                        "r_int": s.cat.page_rev("r_int").unwrap()
                    }
                }
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(err_zero.0, 409);

    // 4. NOT blanket-banned: deleting c_unused (neither r_locked nor r_trashed_empty holds a value!) -> SUCCEEDS!
    tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "editor");
        let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
        d["columns"].list_mut()?.retain(|c| c["id"] != "c_unused");
        let mut r1 = project_page(&s, raw(db, "pages", "r_pub")?)?;
        r1["props"].drop_key("c_unused");
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}, "pages": {"r_pub": r1}},
                "versions": {
                    "dbs": {"db_src": s.cat.dbs["db_src"].rev},
                    "pages": {"r_pub": s.cat.page_rev("r_pub").unwrap()}
                }
            }),
            false,
        )?;
        assert!(!raw(db, "dbs", "db_src")?["columns"]
            .items()
            .iter()
            .any(|c| c["id"] == "c_unused"));
        Ok(())
    })
    .unwrap();

    // 5. Checkbox false on r_locked (unchecked default): deleting c_flag (after cleaning r_pub=true) SUCCEEDS,
    //    re-adding c_flag as text fails 409 (no type corruption), while Undo re-adding as check SUCCEEDS!
    tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "editor");
        let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
        d["columns"].list_mut()?.retain(|c| c["id"] != "c_flag");
        let mut r1 = project_page(&s, raw(db, "pages", "r_pub")?)?;
        r1["props"].drop_key("c_flag");
        let mut r2 = project_page(&s, raw(db, "pages", "r_int")?)?;
        r2["props"].drop_key("c_flag");
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}, "pages": {"r_pub": r1, "r_int": r2}},
                "versions": {
                    "dbs": {"db_src": s.cat.dbs["db_src"].rev},
                    "pages": {
                        "r_pub": s.cat.page_rev("r_pub").unwrap(),
                        "r_int": s.cat.page_rev("r_int").unwrap()
                    }
                }
            }),
            false,
        )?;
        Ok(())
    })
    .unwrap();

    let err_wrong_readd = tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "editor");
        let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
        d["columns"].list_mut()?.push(json!({
            "id": "c_flag",
            "type": "text",
            "name": "文本复用",
            "width": 150,
            "options": []
        }));
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}},
                "versions": {"dbs": {"db_src": s.cat.dbs["db_src"].rev}, "pages": {}}
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(err_wrong_readd.0, 409);

    // Undo re-adding c_flag as check succeeds!
    tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "editor");
        let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
        d["columns"].list_mut()?.push(json!({
            "id": "c_flag",
            "type": "check",
            "name": "已审批",
            "width": 110,
            "options": []
        }));
        let mut r1 = project_page(&s, raw(db, "pages", "r_pub")?)?;
        r1["props"]["c_flag"] = true.into();
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}, "pages": {"r_pub": r1}},
                "versions": {
                    "dbs": {"db_src": s.cat.dbs["db_src"].rev},
                    "pages": {"r_pub": s.cat.page_rev("r_pub").unwrap()}
                }
            }),
            false,
        )?;
        Ok(())
    })
    .unwrap();
}

#[test]
fn readding_column_id_blocks_legacy_zombie_residual_resurrection_and_type_corruption() {
    let (_tmp, site, mut db) = setup();
    tx(&mut db, true, seed_workspace).unwrap();

    // Simulate pre-existing legacy zombie prop "c_zombie" stored in SQLite on r_trashed & r_pub while column is absent
    tx(&mut db, true, |db| {
        let rev = event(db, "owner", "legacy_zombie")?;
        let mut r_trashed = make_record(
            "r_trashed",
            "历史残值行",
            "p_src",
            "db_src",
            3,
            json!({"c_zombie": "历史遗留绝密残值"}),
        );
        r_trashed["trash"] = 6666.into();
        persist(db, "pages", "r_trashed", &r_trashed, rev, "owner")?;
        let mut r1 = raw(db, "pages", "r_pub")?;
        r1["props"]["c_zombie_vis"] = "可见行僵尸残值".into();
        persist(db, "pages", "r_pub", &r1, rev, "owner")?;
        let mut d = raw(db, "dbs", "db_src")?;
        d["order"].list_mut()?.push(json!("r_trashed"));
        d["seq"] = 3.into();
        persist(db, "dbs", "db_src", &d, rev, "owner")?;
        bump(db)?;
        Ok(())
    })
    .unwrap();

    // Projection never leaks orphaned zombie props
    tx(&mut db, false, |db| {
        let s = scope_of(&site, db, "owner");
        assert!(project_page(&s, raw(db, "pages", "r_trashed")?)?["props"]
            .get("c_zombie")
            .is_none());
        Ok(())
    })
    .unwrap();

    // Re-adding c_zombie as text, number, or formula MUST all fail with 409 & zero leak
    for (typ, extra) in [
        ("text", json!({})),
        ("number", json!({})),
        ("formula", json!({"formula": "1"})),
    ] {
        let err = tx(&mut db, true, |db| {
            let s = scope_of(&site, db, "editor");
            let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
            let mut col = json!({
                "id": "c_zombie",
                "type": typ,
                "name": "复用列",
                "width": 150,
                "options": []
            });
            col.merge(extra.clone());
            d["columns"].list_mut()?.push(col);
            save(
                &s,
                &json!({
                    "delta": {"dbs": {"db_src": d}},
                    "versions": {"dbs": {"db_src": s.cat.dbs["db_src"].rev}, "pages": {}}
                }),
                false,
            )
        })
        .unwrap_err();
        assert_eq!(err.0, 409, "re-add as {typ} must reject zombie residual");
        assert_no_leak(&err, &["r_trashed", "历史残值行", "历史遗留绝密残值"]);
    }

    // Even editing r_pub.title + re-adding c_zombie_vis in the same commit MUST NOT resurrect via overlay carryover
    let err_carry = tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "owner");
        let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
        d["columns"].list_mut()?.push(json!({
            "id": "c_zombie_vis",
            "type": "number",
            "name": "复用列2",
            "width": 150,
            "options": []
        }));
        let mut r1 = project_page(&s, raw(db, "pages", "r_pub")?)?;
        r1["title"] = "顺带改标题".into();
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}, "pages": {"r_pub": r1}},
                "versions": {
                    "dbs": {"db_src": s.cat.dbs["db_src"].rev},
                    "pages": {"r_pub": s.cat.page_rev("r_pub").unwrap()}
                }
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(err_carry.0, 409);
}

#[test]
fn change_column_type_target_and_options_prevent_residual_resurrection_and_oracle() {
    let (_tmp, site, mut db) = setup();
    tx(&mut db, true, seed_workspace).unwrap();

    // Add locked record with numeric-looking string "42" in c_secret, plus trashed record with "内部",
    // and visible row r_rel_hid with hidden target row_a_hid.
    tx(&mut db, true, |db| {
        let rev = event(db, "owner", "seed_type_cases")?;
        let mut r_locked = make_record(
            "r_locked",
            "锁定数字串行",
            "p_src",
            "db_src",
            3,
            json!({
                "c_secret": "42",
                "c_level": "内部",
                "c_person": ["owner"],
                "c_rel": ["row_a_vis"]
            }),
        );
        r_locked["locked"] = true.into();
        let mut r_trashed = make_record(
            "r_trashed",
            "回收站选项行",
            "p_src",
            "db_src",
            4,
            json!({"c_level": "内部", "c_secret": "机密文本"}),
        );
        r_trashed["trash"] = 5555.into();
        let r_rel_hid = make_record(
            "r_rel_hid",
            "含隐藏关联行",
            "p_src",
            "db_src",
            5,
            json!({"c_rel": ["row_a_hid"]}),
        );
        persist(db, "pages", "r_locked", &r_locked, rev, "owner")?;
        persist(db, "pages", "r_trashed", &r_trashed, rev, "owner")?;
        persist(db, "pages", "r_rel_hid", &r_rel_hid, rev, "owner")?;
        let mut d = raw(db, "dbs", "db_src")?;
        d["order"]
            .list_mut()?
            .extend([json!("r_locked"), json!("r_trashed"), json!("r_rel_hid")]);
        d["seq"] = 5.into();
        persist(db, "dbs", "db_src", &d, rev, "owner")?;
        bump(db)?;
        Ok(())
    })
    .unwrap();

    // 1. Editor tries type changes on c_secret: text -> number, text -> select(["42"]), text -> formula, text -> date
    //    ALL MUST return uniform 409 (closing value-probing oracle AND blocking residual resurrection)!
    for (new_type, opts, extra) in [
        ("number", json!([]), json!({})),
        (
            "select",
            json!([{"name": "42", "color": "blue"}]),
            json!({}),
        ),
        ("formula", json!([]), json!({"formula": "1"})),
        ("date", json!([]), json!({})),
    ] {
        let err = tx(&mut db, true, |db| {
            let s = scope_of(&site, db, "editor");
            let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
            for c in d["columns"].list_mut()? {
                if c["id"] == "c_secret" {
                    c["type"] = new_type.into();
                    c["options"] = opts.clone();
                    c.merge(extra.clone());
                }
            }
            let mut r1 = project_page(&s, raw(db, "pages", "r_pub")?)?;
            r1["props"].drop_key("c_secret");
            let mut r2 = project_page(&s, raw(db, "pages", "r_int")?)?;
            r2["props"].drop_key("c_secret");
            save(
                &s,
                &json!({
                    "delta": {"dbs": {"db_src": d}, "pages": {"r_pub": r1, "r_int": r2}},
                    "versions": {
                        "dbs": {"db_src": s.cat.dbs["db_src"].rev},
                        "pages": {
                            "r_pub": s.cat.page_rev("r_pub").unwrap(),
                            "r_int": s.cat.page_rev("r_int").unwrap()
                        }
                    }
                }),
                false,
            )
        })
        .unwrap_err();
        assert_eq!(err.0, 409, "text -> {new_type} must uniformly reject 409");
        assert_no_leak(
            &err,
            &[
                "r_locked",
                "r_trashed",
                "锁定数字串行",
                "回收站选项行",
                "机密文本",
            ],
        );
    }

    // 2. person -> multi with protected record holding ["owner"] -> 409 (blocks user-ID exposure)
    let err_person_multi = tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "editor");
        let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
        for c in d["columns"].list_mut()? {
            if c["id"] == "c_person" {
                c["type"] = "multi".into();
                c["options"] = json!([{"name": "owner", "color": "blue"}]);
            }
        }
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}},
                "versions": {"dbs": {"db_src": s.cat.dbs["db_src"].rev}, "pages": {}}
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(err_person_multi.0, 409);

    // 3. relation -> multi (attempting to exfiltrate hidden target row_a_hid on visible row r_rel_hid) -> 409!
    let err_rel_multi = tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "editor");
        let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
        for c in d["columns"].list_mut()? {
            if c["id"] == "c_rel" {
                c["type"] = "multi".into();
                c.drop_key("target");
            }
        }
        let mut r1 = project_page(&s, raw(db, "pages", "r_pub")?)?;
        r1["props"].drop_key("c_rel");
        let mut r2 = project_page(&s, raw(db, "pages", "r_int")?)?;
        r2["props"].drop_key("c_rel");
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}, "pages": {"r_pub": r1, "r_int": r2}},
                "versions": {
                    "dbs": {"db_src": s.cat.dbs["db_src"].rev},
                    "pages": {
                        "r_pub": s.cat.page_rev("r_pub").unwrap(),
                        "r_int": s.cat.page_rev("r_int").unwrap()
                    }
                }
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(err_rel_multi.0, 409);
    assert_no_leak(&err_rel_multi, &["row_a_hid", "隐藏目标A"]);

    // 4. relation target switch db_target_a -> db_target_b while r_locked/r_rel_hid hold db_target_a IDs -> 409!
    let err_rel_target = tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "editor");
        let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
        for c in d["columns"].list_mut()? {
            if c["id"] == "c_rel" {
                c["target"] = "db_target_b".into();
            }
        }
        let mut r1 = project_page(&s, raw(db, "pages", "r_pub")?)?;
        r1["props"].drop_key("c_rel");
        let mut r2 = project_page(&s, raw(db, "pages", "r_int")?)?;
        r2["props"].drop_key("c_rel");
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}, "pages": {"r_pub": r1, "r_int": r2}},
                "versions": {
                    "dbs": {"db_src": s.cat.dbs["db_src"].rev},
                    "pages": {
                        "r_pub": s.cat.page_rev("r_pub").unwrap(),
                        "r_int": s.cat.page_rev("r_int").unwrap()
                    }
                }
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(err_rel_target.0, 409);

    // 5. Removing select option "内部" held by r_locked / r_trashed -> 409, while removing unused option "未使用选项" -> OK!
    let err_rm_opt = tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "editor");
        let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
        for c in d["columns"].list_mut()? {
            if c["id"] == "c_level" {
                c["options"].list_mut()?.retain(|o| o["name"] != "内部");
            }
        }
        let mut r2 = project_page(&s, raw(db, "pages", "r_int")?)?;
        r2["props"]["c_level"] = "".into();
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}, "pages": {"r_int": r2}},
                "versions": {
                    "dbs": {"db_src": s.cat.dbs["db_src"].rev},
                    "pages": {"r_int": s.cat.page_rev("r_int").unwrap()}
                }
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(err_rm_opt.0, 409);

    tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "editor");
        let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
        for c in d["columns"].list_mut()? {
            if c["id"] == "c_level" {
                c["options"]
                    .list_mut()?
                    .retain(|o| o["name"] != "未使用选项");
            }
        }
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}},
                "versions": {"dbs": {"db_src": s.cat.dbs["db_src"].rev}, "pages": {}}
            }),
            false,
        )?;
        Ok(())
    })
    .unwrap();

    // 6. Owner (FULL) converting c_secret text -> formula WITHOUT clearing rows -> 409;
    //    WITH clearing all rows -> OK, and then formula -> text -> OK with zero residual!
    let err_uncleaned_formula = tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "owner");
        let mut d = raw(db, "dbs", "db_src")?;
        for c in d["columns"].list_mut()? {
            if c["id"] == "c_secret" {
                c["type"] = "formula".into();
                c["formula"] = "1".into();
            }
        }
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}},
                "versions": {"dbs": {"db_src": s.cat.dbs["db_src"].rev}, "pages": {}}
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(err_uncleaned_formula.0, 409);

    tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "owner");
        let mut d = raw(db, "dbs", "db_src")?;
        for c in d["columns"].list_mut()? {
            if c["id"] == "c_secret" {
                c["type"] = "formula".into();
                c["formula"] = "1".into();
            }
        }
        let mut delta_pages = json!({});
        let mut ver_pages = json!({});
        for pid in ["r_pub", "r_int", "r_locked", "r_trashed"] {
            let mut p = raw(db, "pages", pid)?;
            p["props"].drop_key("c_secret");
            delta_pages[pid] = p;
            ver_pages[pid] = s.cat.page_rev(pid).unwrap().into();
        }
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}, "pages": delta_pages},
                "versions": {"dbs": {"db_src": s.cat.dbs["db_src"].rev}, "pages": ver_pages}
            }),
            false,
        )?;
        let s2 = scope_of(&site, db, "owner");
        let mut d2 = raw(db, "dbs", "db_src")?;
        for c in d2["columns"].list_mut()? {
            if c["id"] == "c_secret" {
                c["type"] = "text".into();
                c.drop_key("formula");
            }
        }
        save(
            &s2,
            &json!({
                "delta": {"dbs": {"db_src": d2}},
                "versions": {"dbs": {"db_src": s2.cat.dbs["db_src"].rev}, "pages": {}}
            }),
            false,
        )?;
        for pid in ["r_pub", "r_int", "r_locked", "r_trashed"] {
            assert!(raw(db, "pages", pid)?["props"].get("c_secret").is_none());
        }
        Ok(())
    })
    .unwrap();

    // 7. Same-tx newly created record cannot smuggle a dropped option or computed-column value
    let err_new_row_smuggle = tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "owner");
        let mut d = raw(db, "dbs", "db_src")?;
        for c in d["columns"].list_mut()? {
            if c["id"] == "c_level" {
                c["options"].list_mut()?.retain(|o| o["name"] != "内部");
            }
        }
        d["order"].list_mut()?.push("r_new_smuggle".into());
        let mut r_int = raw(db, "pages", "r_int")?;
        r_int["props"]["c_level"] = "公开".into();
        let r_new = make_record(
            "r_new_smuggle",
            "同事务新增行",
            "p_src",
            "db_src",
            99,
            json!({"c_level": "内部"}),
        );
        save(
            &s,
            &json!({
                "delta": {
                    "dbs": {"db_src": d},
                    "pages": {"r_int": r_int, "r_new_smuggle": r_new}
                },
                "versions": {
                    "dbs": {"db_src": s.cat.dbs["db_src"].rev},
                    "pages": {"r_int": s.cat.page_rev("r_int").unwrap()}
                }
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(err_new_row_smuggle.0, 409);
}

#[test]
fn normal_delete_rename_same_tx_cleanup_undo_restore_and_concurrent_race() {
    let (_tmp, site, mut db) = setup();
    tx(&mut db, true, seed_workspace).unwrap();

    // Add a trashed row & locked row owned by owner (owner CAN see & clean them in same tx)
    tx(&mut db, true, |db| {
        let rev = event(db, "owner", "add_owner_rows")?;
        let mut r_trashed = make_record(
            "r_trashed",
            "回收站行",
            "p_src",
            "db_src",
            3,
            json!({"c_secret": "旧值T"}),
        );
        r_trashed["trash"] = 4444.into();
        let mut r_locked = make_record(
            "r_locked",
            "锁定行",
            "p_src",
            "db_src",
            4,
            json!({"c_secret": "旧值L"}),
        );
        r_locked["locked"] = true.into();
        persist(db, "pages", "r_trashed", &r_trashed, rev, "owner")?;
        persist(db, "pages", "r_locked", &r_locked, rev, "owner")?;
        let mut d = raw(db, "dbs", "db_src")?;
        d["order"]
            .list_mut()?
            .extend([json!("r_trashed"), json!("r_locked")]);
        d["seq"] = 4.into();
        persist(db, "dbs", "db_src", &d, rev, "owner")?;
        bump(db)?;
        Ok(())
    })
    .unwrap();

    // 1. Normal column rename + option add/recolor by Editor succeeds even with r_trashed & r_locked holding values!
    tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "editor");
        let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
        for c in d["columns"].list_mut()? {
            if c["id"] == "c_secret" {
                c["name"] = "机密备注-改名".into();
            }
            if c["id"] == "c_level" {
                c["options"]
                    .list_mut()?
                    .push(json!({"name": "归档", "color": "purple"}));
            }
        }
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}},
                "versions": {"dbs": {"db_src": s.cat.dbs["db_src"].rev}, "pages": {}}
            }),
            false,
        )?;
        assert_eq!(raw(db, "pages", "r_trashed")?["props"]["c_secret"], "旧值T");
        assert_eq!(raw(db, "pages", "r_locked")?["props"]["c_secret"], "旧值L");
        Ok(())
    })
    .unwrap();

    // 2. Owner deletes c_secret WITH same-tx cleanup of all rows -> SUCCEEDS!
    let pre_delete_db = raw(&db, "dbs", "db_src").unwrap();
    let pre_delete_rows: HashMap<&str, J> = ["r_pub", "r_int", "r_trashed", "r_locked"]
        .into_iter()
        .map(|id| (id, raw(&db, "pages", id).unwrap()))
        .collect();
    tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "owner");
        let mut d = raw(db, "dbs", "db_src")?;
        d["columns"].list_mut()?.retain(|c| c["id"] != "c_secret");
        let mut delta_pages = json!({});
        let mut ver_pages = json!({});
        for pid in ["r_pub", "r_int", "r_trashed", "r_locked"] {
            let mut p = raw(db, "pages", pid)?;
            p["props"].drop_key("c_secret");
            delta_pages[pid] = p;
            ver_pages[pid] = s.cat.page_rev(pid).unwrap().into();
        }
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}, "pages": delta_pages},
                "versions": {"dbs": {"db_src": s.cat.dbs["db_src"].rev}, "pages": ver_pages}
            }),
            false,
        )?;
        Ok(())
    })
    .unwrap();

    // 3. Browser Undo restores c_secret column AND original values on all rows -> SUCCEEDS!
    tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "owner");
        let mut delta_pages = json!({});
        let mut ver_pages = json!({});
        for (pid, orig) in &pre_delete_rows {
            delta_pages[*pid] = orig.clone();
            ver_pages[*pid] = s.cat.page_rev(pid).unwrap().into();
        }
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": pre_delete_db.clone()}, "pages": delta_pages},
                "versions": {"dbs": {"db_src": s.cat.dbs["db_src"].rev}, "pages": ver_pages}
            }),
            false,
        )?;
        assert_eq!(raw(db, "pages", "r_pub")?["props"]["c_secret"], "可见文本");
        assert_eq!(raw(db, "pages", "r_trashed")?["props"]["c_secret"], "旧值T");
        assert_eq!(raw(db, "pages", "r_locked")?["props"]["c_secret"], "旧值L");
        Ok(())
    })
    .unwrap();

    // 4. Trash restore of r_trashed & page history API both work cleanly!
    tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "owner");
        let mut r = raw(db, "pages", "r_trashed")?;
        r.drop_key("trash");
        save(
            &s,
            &json!({
                "delta": {"pages": {"r_trashed": r}},
                "versions": {"pages": {"r_trashed": s.cat.page_rev("r_trashed").unwrap()}, "dbs": {}}
            }),
            false,
        )?;
        let s2 = scope_of(&site, db, "owner");
        let hist = history(&s2, &json!({"page": "r_pub"}))?;
        assert!(hist["history"].items().len() >= 3);
        let first_rev = hist["history"].items().last().unwrap()["rev"].n();
        let snap = history(&s2, &json!({"page": "r_pub", "rev": first_rev}))?;
        assert_eq!(snap["history"]["props"]["c_secret"], "可见文本");
        Ok(())
    })
    .unwrap();

    // 5. Concurrent insert + stale delete-column race: peer/editor inserts r_race with c_unused="并发新值",
    //    then owner submits stale delete of c_unused based on prior db rev -> 409 (no orphan left behind)!
    let (stale_db, stale_db_rev, stale_r1, stale_r1_rev) = tx(&mut db, false, |db| {
        let s = scope_of(&site, db, "owner");
        let mut d = raw(db, "dbs", "db_src")?;
        d["columns"].list_mut()?.retain(|c| c["id"] != "c_unused");
        let mut r1 = raw(db, "pages", "r_pub")?;
        r1["props"].drop_key("c_unused");
        Ok((
            d,
            s.cat.dbs["db_src"].rev,
            r1,
            s.cat.page_rev("r_pub").unwrap(),
        ))
    })
    .unwrap();

    tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "editor");
        let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
        d["order"].list_mut()?.push(json!("r_race"));
        d["seq"] = 5.into();
        let r_race = make_record(
            "r_race",
            "并发新行",
            "p_src",
            "db_src",
            5,
            json!({"c_unused": "并发新值"}),
        );
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}, "pages": {"r_race": r_race}},
                "versions": {"dbs": {"db_src": s.cat.dbs["db_src"].rev}, "pages": {}}
            }),
            false,
        )?;
        Ok(())
    })
    .unwrap();

    let race_err = tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "owner");
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": stale_db}, "pages": {"r_pub": stale_r1}},
                "versions": {"dbs": {"db_src": stale_db_rev}, "pages": {"r_pub": stale_r1_rev}}
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(race_err.0, 409);
}

#[test]
fn permissions_and_rules_regression() {
    let (_tmp, site, mut db) = setup();
    tx(&mut db, true, seed_workspace).unwrap();

    // 1. Viewer (1), Commenter (2), Record-only (3) cannot delete or rename columns -> always 403
    for user in ["viewer", "commenter", "receditor"] {
        let err = tx(&mut db, true, |db| {
            let s = scope_of(&site, db, user);
            let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
            d["columns"].list_mut()?.retain(|c| c["id"] != "c_unused");
            save(
                &s,
                &json!({
                    "delta": {"dbs": {"db_src": d}},
                    "versions": {"dbs": {"db_src": s.cat.dbs["db_src"].rev}, "pages": {}}
                }),
                false,
            )
        })
        .unwrap_err();
        assert_eq!(err.0, 403, "{user} must be rejected with 403");
    }

    // 2. Public anonymous link (role=4, records=true) cannot edit columns -> 403
    let pub_err = tx(&mut db, true, |db| {
        let owner = scope_of(&site, db, "owner");
        let anon = owner.preview(json!({
            "id": "lnk1",
            "pid": "p_src",
            "role": EDIT,
            "children": true,
            "records": true,
            "uploads": false
        }))?;
        let mut d = project_db(&anon, raw(db, "dbs", "db_src")?)?;
        d["columns"][0]["name"] = "访客改名".into();
        save(
            &anon,
            &json!({
                "delta": {"dbs": {"db_src": d}},
                "versions": {"dbs": {"db_src": anon.cat.dbs["db_src"].rev}, "pages": {}}
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(pub_err.0, 403);

    // 3. db.locked=true blocks Editor (role=4) with 403
    tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "owner");
        let mut d = raw(db, "dbs", "db_src")?;
        d["locked"] = true.into();
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}},
                "versions": {"dbs": {"db_src": s.cat.dbs["db_src"].rev}, "pages": {}}
            }),
            false,
        )?;
        Ok(())
    })
    .unwrap();
    let locked_db_err = tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "editor");
        let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
        d["columns"][0]["name"] = "编辑改名".into();
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}},
                "versions": {"dbs": {"db_src": s.cat.dbs["db_src"].rev}, "pages": {}}
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(locked_db_err.0, 403);

    // Unlock DB, then configure rules (schemaLocked for Editor, person & column rules for Owner)
    tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "owner");
        let mut d = raw(db, "dbs", "db_src")?;
        d["locked"] = false.into();
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}},
                "versions": {"dbs": {"db_src": s.cat.dbs["db_src"].rev}, "pages": {}}
            }),
            false,
        )?;
        let s2 = scope_of(&site, db, "owner");
        sharing::handle(
            &s2,
            "rules",
            &json!({
                "page": "p_src",
                "db": "db_src",
                "rules": {
                    "person": "c_person",
                    "onlyAssigned": true,
                    "assigned": 3,
                    "columns": {"c_secret": {"default": 0}}
                }
            }),
        )?;
        Ok(())
    })
    .unwrap();

    // Editor gets 403 because of rules (schemaLocked)
    let schema_locked_err = tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "editor");
        let mut d = project_db(&s, raw(db, "dbs", "db_src")?)?;
        d["columns"][0]["name"] = "受限改名".into();
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}},
                "versions": {"dbs": {"db_src": s.cat.dbs["db_src"].rev}, "pages": {}}
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(schema_locked_err.0, 403);

    // Owner deleting c_secret while column rule exists -> 409 "需要先解除列权限规则"
    let rule_col_err = tx(&mut db, true, |db| {
        let s = scope_of(&site, db, "owner");
        let mut d = raw(db, "dbs", "db_src")?;
        d["columns"].list_mut()?.retain(|c| c["id"] != "c_secret");
        save(
            &s,
            &json!({
                "delta": {"dbs": {"db_src": d}},
                "versions": {"dbs": {"db_src": s.cat.dbs["db_src"].rev}, "pages": {}}
            }),
            false,
        )
    })
    .unwrap_err();
    assert_eq!(rule_col_err.0, 409);
    assert_eq!(rule_col_err.1["error"], "需要先解除列权限规则");
}
