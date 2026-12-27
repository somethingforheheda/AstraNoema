//! Server-side authorization and guard tests for built-in agent proposals
//! (`agent.rs` and `agent_guard.rs`).
use crate::{
    agent,
    agent_guard::{automatic, check, rememberable},
    auth::account,
    common::*,
    live::Hub,
    projection::project_page,
    scope::Scope,
    site::Site,
    store::save,
};

type Prop = (String, bool, String);

struct Env(PathBuf, Site, crate::site::Lease, Hub);
impl Drop for Env {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn sc<'a>(site: &'a Site, db: &'a Db, user: &str) -> Result<Scope<'a>> {
    let mut u = account(db, user)?;
    u.sid = format!("sess-{user}");
    Scope::new(site, db, u)
}
fn blk(id: &str, html: &str) -> J {
    json!({"id": id, "type": "text", "html": html, "depth": 0})
}
fn db_blk(id: &str, did: &str) -> J {
    json!({"id": id, "type": "database", "db": did, "views": [{"id": format!("v_{did}"), "name": "Table", "layout": "table", "filters": [], "sorts": [], "hidden": [], "widths": {}, "wrap": {}, "calc": {}}]})
}
fn db_obj(id: &str, host: &str, order: &[&str]) -> J {
    json!({"id": id, "page": host, "title": id, "order": order, "seq": order.len(), "templates": [], "columns": [{"id": "title", "type": "title", "name": "Name", "width": 280, "options": []}]})
}
fn req(pages: &[&str], dbs: &[&str], whole: Option<&str>) -> J {
    json!({"mode": "agent", "pages": pages, "dbs": dbs, "explicitDbs": [], "wholePage": whole, "approval": "ask"})
}
fn draft(s: &Scope, whole: Option<&str>, bind: J, ops: J, v: J, delta: J) -> J {
    json!({"access": s.cat.epoch, "whole": whole, "agent_binding": bind, "ops": ops, "removed": {}, "independent": false, "audience": "private", "rememberPage": null, "message": {"label": "AI · 确认修改", "versions": v, "delta": delta}})
}
fn pg_draft(s: &Scope, pid: &str, after: J, whole: Option<&str>, bind: J, ops: J) -> J {
    let v = json!({"pages": {pid: s.cat.page_rev(pid).unwrap()}, "dbs": {}});
    let delta = json!({"pages": {pid: after}, "dbs": {}});
    draft(s, whole, bind, ops, v, delta)
}
fn append(s: &Scope, pid: &str, bid: &str, whole: Option<&str>, bind: J) -> J {
    let mut after = project_page(s, raw(s.db, "pages", pid).unwrap()).unwrap();
    after["blocks"].list_mut().unwrap().push(blk(bid, "Added"));
    let ops = json!([{"tool": "append_markdown", "target": pid, "block": bid, "blocks": [bid], "arguments": {"page_id": pid, "markdown": "Added"}}]);
    let mut d = pg_draft(s, pid, after, whole, bind.clone(), ops);
    if bind.is_null() {
        d["rememberPage"] = pid.into();
    }
    d
}
fn deny(s: &Scope, d: &mut J, r: &J) -> u16 {
    check(s, d, Some(r)).unwrap_err().0
}

impl Env {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("bnt-agent-{}", uid()));
        let site = Site::open(root.clone(), String::new(), true).unwrap();
        let db = site.db().unwrap();
        db.execute_batch("INSERT INTO users(id,username,name,kind) VALUES ('owner','u_owner','Owner','owner'),('peer','u_peer','Peer','member'),('guest1','u_guest','Guest','guest');").unwrap();
        let pg = |id: &str, p: Option<&str>, b: J| json!({"id": id, "title": id, "parent": p, "blocks": b, "props": {}, "created": 1000, "updated": 1000});
        let row = |id: &str, p: &str, d: &str, n: i64| json!({"id": id, "title": id, "parent": p, "db": d, "num": n, "blocks": [blk(&format!("b_{id}"), "row")], "props": {}, "created": 1000, "updated": 1000});
        let env = Self(root, site, db, Hub::new());
        let msg = json!({"label": "seed", "versions": {"pages": {}, "dbs": {}}, "delta": {
            "pages": {
                "p_home": pg("p_home", None, json!([blk("b0", "First"), blk("b1", "Second"), blk("b2", "Third"), {"id": "b_ch", "type": "page", "page": "p_child", "depth": 0}, db_blk("blk_a", "db_a")])),
                "p_child": pg("p_child", Some("p_home"), json!([blk("bc0", "Child")])),
                "p_other": pg("p_other", None, json!([blk("bo0", "Other"), db_blk("blk_b", "db_b")])),
                "row_a": row("row_a", "p_home", "db_a", 1), "row_b": row("row_b", "p_home", "db_a", 2),
                "row_c": row("row_c", "p_other", "db_b", 1)
            },
            "dbs": {"db_a": db_obj("db_a", "p_home", &["row_a", "row_b"]), "db_b": db_obj("db_b", "p_other", &["row_c"])}
        }});
        save(&env.scope("owner"), &msg, true).unwrap();
        env
    }
    fn scope(&self, u: &str) -> Scope<'_> {
        sc(&self.1, &self.2, u).unwrap()
    }
    fn run<T>(&mut self, u: &str, f: impl FnOnce(&Hub, &Scope) -> Result<T>) -> Result<T> {
        let (site, hub) = (&self.1, &self.3);
        tx(&mut self.2, true, |db| f(hub, &sc(site, db, u)?))
    }
    fn sql(&mut self, batch: &str) {
        tx(&mut self.2, true, |db| {
            db.execute_batch(batch)?;
            bump(db)
        })
        .unwrap();
    }
    fn resolve(&mut self, u: &str, m: J) -> Result<J> {
        self.run(u, |h, s| agent::resolve(h, s, &m))
    }
    fn prop(&mut self, u: &str, t: (&str, &str), w: Option<&str>, m: (&str, &str)) -> Result<Prop> {
        self.run(u, |h, s| {
            let r = json!({"mode": "agent", "pages": [t.0], "dbs": [], "wholePage": w, "approval": m.0, "remember": false});
            let body = json!({"draft": append(s, t.0, t.1, w, J::Null), "decision": m.1, "approval": m.0});
            let (ack, auto) = agent::propose(h, s, &r, body)?;
            let c = &ack["card"];
            Ok((c["id"].s().to_owned(), auto, c["audience"].s().to_owned()))
        })
    }
    fn has_block(&self, pid: &str, bid: &str) -> bool {
        let p = raw(&self.2, "pages", pid).unwrap();
        p["blocks"].items().iter().any(|b| b["id"] == bid)
    }
}

#[test]
fn selection_and_projected_scope_boundaries() {
    let mut e = Env::new();
    e.sql("INSERT INTO acl VALUES('p_child','peer',4),('row_a','peer',4)");
    let s = e.scope("owner");
    let mut sel = req(&["p_home", "p_other"], &[], Some("p_home"));
    sel["blockIds"] = json!(["b1"]);
    let edit_home = |idx: usize, bid: &str| {
        let mut p = project_page(&s, raw(s.db, "pages", "p_home").unwrap()).unwrap();
        p["blocks"][idx]["html"] = "Updated".into();
        let ops = json!([{"tool": "edit_block", "target": "p_home", "arguments": {"page_id": "p_home", "block_id": bid, "text": "Updated"}}]);
        pg_draft(&s, "p_home", p, Some("p_home"), J::Null, ops)
    };
    check(&s, &mut edit_home(1, "b1"), Some(&sel)).unwrap();
    assert_eq!(deny(&s, &mut edit_home(0, "b0"), &sel), 403);
    let mut out = append(&s, "p_other", "b_out", Some("p_home"), J::Null);
    assert_eq!(deny(&s, &mut out, &sel), 403);
    // Collaborator editing isolated child/record gets projected nulls and cannot inject parent/db.
    let sp = e.scope("peer");
    let rec_req = req(&["row_a"], &[], Some("row_a"));
    let mut rec = append(&sp, "row_a", "b_ok", Some("row_a"), J::Null);
    let d = &rec["message"]["delta"]["pages"]["row_a"];
    assert!(d["parent"].is_null() && d["db"].is_null());
    check(&sp, &mut rec, Some(&rec_req)).unwrap();
    let mut bad_db = rec.clone();
    bad_db["message"]["delta"]["pages"]["row_a"]["db"] = "db_a".into();
    assert_eq!(deny(&sp, &mut bad_db, &rec_req), 403);
    rec["message"]["delta"]["pages"]["row_a"]["parent"] = "p_home".into();
    assert_eq!(deny(&sp, &mut rec, &rec_req), 403);
    let child_req = req(&["p_child"], &[], Some("p_child"));
    let mut child = append(&sp, "p_child", "b_ch", Some("p_child"), J::Null);
    check(&sp, &mut child, Some(&child_req)).unwrap();
    child["message"]["delta"]["pages"]["p_child"]["parent"] = "p_other".into();
    assert_eq!(deny(&sp, &mut child, &child_req), 403);
}

#[test]
fn create_database_in_selected_record_only() {
    let e = Env::new();
    let s = e.scope("owner");
    let r = req(&[], &["db_a"], None);
    let make = |host: &str, did: &str| {
        let mut p = project_page(&s, raw(s.db, "pages", host).unwrap()).unwrap();
        let blk = db_blk(&format!("blk_{did}"), did);
        p["blocks"].list_mut().unwrap().push(blk);
        let ops = json!([{"tool": "create_database", "target": host, "database": did, "arguments": {"page_id": host, "title": did}}]);
        let v = json!({"pages": {host: s.cat.page_rev(host).unwrap()}, "dbs": {}});
        let delta = json!({"pages": {host: p}, "dbs": {did: db_obj(did, host, &[])}});
        draft(&s, None, J::Null, ops, v, delta)
    };
    check(&s, &mut make("row_a", "db_nested"), Some(&r)).unwrap();
    assert_eq!(deny(&s, &mut make("p_other", "db_bad1"), &r), 403);
    assert_eq!(deny(&s, &mut make("row_c", "db_bad2"), &r), 403);
}

#[test]
fn record_reparent_and_cross_db_boundaries() {
    let mut e = Env::new();
    let reparent = |s: &Scope, parent: &str| {
        let mut rec = project_page(s, raw(s.db, "pages", "row_b").unwrap()).unwrap();
        rec["parent"] = parent.into();
        let ops = json!([{"tool": "update_record", "target": "row_b", "database": "db_a", "arguments": {"page_id": "row_b", "parent_record_id": parent}}]);
        pg_draft(s, "row_b", rec, None, J::Null, ops)
    };
    let db_a = req(&[], &["db_a"], None);
    let s = e.scope("owner");
    let mut to_sib = reparent(&s, "row_a");
    check(&s, &mut to_sib, Some(&db_a)).unwrap();
    save(&s, &to_sib["message"], true).unwrap();
    let s2 = e.scope("owner");
    let mut to_host = reparent(&s2, "p_home");
    check(&s2, &mut to_host, Some(&db_a)).unwrap();
    save(&s2, &to_host["message"], true).unwrap();
    let s3 = e.scope("owner");
    let mut moved = project_page(&s3, raw(s3.db, "pages", "p_other").unwrap()).unwrap();
    moved["parent"] = "p_home".into();
    let ops = json!([{"tool": "update_page", "target": "p_other", "arguments": {"page_id": "p_other", "title": "p_other"}}]);
    let mut bad = pg_draft(&s3, "p_other", moved, None, J::Null, ops);
    let pg_req = req(&["p_home", "p_other"], &[], None);
    assert_eq!(deny(&s3, &mut bad, &pg_req), 403);
    let both = req(&["p_other"], &["db_a", "db_b"], None);
    assert_eq!(deny(&s3, &mut reparent(&s3, "row_c"), &both), 403);
    assert_eq!(deny(&s3, &mut reparent(&s3, "p_other"), &both), 403);
    e.sql("INSERT INTO acl VALUES('p_home','peer',4);UPDATE pages SET inherit=0 WHERE id='row_a'");
    let sp = e.scope("peer");
    assert_eq!(sp.role("row_a"), 0);
    assert_eq!(deny(&sp, &mut reparent(&sp, "row_a"), &db_a), 403);
}

#[test]
fn shared_agent_revocation_blocks_approval() {
    let mut e = Env::new();
    e.sql("INSERT INTO acl VALUES('p_home','peer',4),('p_other','peer',4)");
    let cfg = |v: &str, allow: bool, p: &[&str], m: &[&str], ed: &[&str]| json!({"version": v, "fixed": true, "allowEdits": allow, "pages": p, "dbs": [], "members": m, "editors": ed});
    let (ph, pr) = (&["p_home"][..], &["peer"][..]);
    let ins_ag = "INSERT OR REPLACE INTO agents VALUES('ag1','owner','Shared',?,?)";
    let del_ag = "DELETE FROM agents WHERE id='ag1'";
    let init = dump(&cfg("v1", true, ph, pr, pr));
    e.2.execute(ins_ag, params![init, now()]).unwrap();
    let id = e
        .run("peer", |h, s| {
            s.db.execute("INSERT INTO agent_runs(id,agent,runner,started,status) VALUES('run1','ag1','peer',?,'running')", [now()])?;
            let bind = json!({"id": "ag1", "version": "v1", "automatic": false, "fixed": true, "allowEdits": true, "pages": ["p_home"], "dbs": []});
            let r = json!({"mode": "agent", "agent": "ag1", "pages": ph, "dbs": [], "wholePage": "p_home", "approval": "ask"});
            let d = append(s, "p_home", "b_ag", Some("p_home"), bind);
            let body = json!({"draft": d, "decision": "ask", "approval": "ask", "agentRun": "run1"});
            let (ack, auto) = agent::propose(h, s, &r, body)?;
            assert!(!auto);
            Ok(ack["card"]["id"].s().to_owned())
        })
        .unwrap();
    let rev = current(&e.2).unwrap();
    for (next, code) in [
        (Some(cfg("v2", false, ph, pr, pr)), 409),
        (Some(cfg("v1", true, ph, pr, &[])), 409),
        (Some(cfg("v1", true, &["p_other"], pr, pr)), 409),
        (Some(cfg("v1", true, ph, &[], &[])), 403),
        (None, 403),
    ] {
        e.2.execute(del_ag, []).unwrap();
        if let Some(c) = next {
            e.2.execute(ins_ag, params![dump(&c), now()]).unwrap();
        }
        let m = json!({"action": "approve", "id": id, "shared": true});
        assert_eq!(e.resolve("peer", m).unwrap_err().0, code);
        assert_eq!(current(&e.2).unwrap(), rev);
    }
    assert!(!e.has_block("p_home", "b_ag"));
    e.resolve("peer", json!({"action": "discard", "id": id}))
        .unwrap();
    let st = scalar::<String>(&e.2, "SELECT status FROM agent_runs WHERE id='run1'", []);
    assert_eq!(st.unwrap(), "discarded");
}

#[test]
fn automatic_approval_and_remember_page_guards() {
    let mut e = Env::new();
    let (rev_m, ask, esc) = (("review", "review"), ("ask", "ask"), ("ask", "review"));
    let (po, ph) = (Some("p_other"), Some("p_home"));
    let (_, auto, _) = e.prop("owner", ("p_other", "b_auto"), po, rev_m).unwrap();
    assert!(auto && e.has_block("p_other", "b_auto"));
    assert!(!e.prop("owner", ("p_other", "b_esc"), po, esc).unwrap().1);
    e.sql("INSERT INTO acl VALUES('p_other','peer',4)");
    let (_, auto_sh, aud_sh) = e.prop("owner", ("p_other", "b_sh"), po, rev_m).unwrap();
    assert!(!auto_sh && aud_sh == "shared");
    let (t, exp) = (now(), now() + 60_000);
    let link = format!("DELETE FROM acl WHERE pid='p_other';INSERT INTO links VALUES('lnk1','h1','owner','p_other',1,0,0,0,{exp},{t},'')");
    e.sql(&link);
    let (_, auto_pub, aud_pub) = e.prop("owner", ("p_other", "b_pub"), po, rev_m).unwrap();
    assert!(!auto_pub && aud_pub == "public");
    assert!(!e.has_block("p_other", "b_sh") && !e.has_block("p_other", "b_pub"));
    e.sql("DELETE FROM links WHERE id='lnk1'");
    let s = e.scope("owner");
    let mut p = raw(s.db, "pages", "p_other").unwrap();
    p["locked"] = true.into();
    let lk_d = pg_draft(&s, "p_other", p, None, J::Null, json!([]));
    save(&s, &lk_d["message"], true).unwrap();
    let s = e.scope("owner");
    let locked = append(&s, "p_other", "b_lk", po, J::Null);
    let p_req = json!({"pages": ["p_other"], "wholePage": "p_other", "approval": "page", "remember": true, "runId": "run_lk", "chat": "c1"});
    assert!(!rememberable(&s, &locked).unwrap());
    assert!(!automatic(&s, &p_req, &locked, "page").unwrap());
    e.sql("INSERT INTO acl VALUES('p_other','peer',4),('p_home','guest1',4)");
    let err_lk = e.prop("peer", ("p_other", "b_lkp"), po, ask).unwrap_err();
    assert_eq!(err_lk.0, 403);
    let sg = e.scope("guest1");
    assert!(!rememberable(&sg, &append(&sg, "p_home", "b_g", ph, J::Null)).unwrap());
    let app = |id| json!({"action": "approve", "id": id, "shared": true, "rememberPage": true});
    let (g_id, ..) = e.prop("guest1", ("p_home", "b_g"), ph, ask).unwrap();
    let rev_g = current(&e.2).unwrap();
    assert_eq!(e.resolve("guest1", app(&g_id)).unwrap_err().0, 403);
    assert_eq!(current(&e.2).unwrap(), rev_g);
    let s2 = e.scope("owner");
    assert!(!rememberable(&s2, &append(&s2, "p_home", "b_nw", None, J::Null)).unwrap());
    assert!(rememberable(&s2, &append(&s2, "p_home", "b_w", ph, J::Null)).unwrap());
    let (nw_id, ..) = e.prop("owner", ("p_home", "b_nw2"), None, ask).unwrap();
    assert_eq!(e.resolve("owner", app(&nw_id)).unwrap_err().0, 409);
}

#[test]
fn model_access_uses_the_live_job_owner_and_sources() {
    use crate::agent_bridge::job_access;
    let mut env = Env::new();
    env.sql(r#"INSERT INTO agents VALUES('job_agent','owner','Test','{"enabled":true,"trigger":"change","pages":["p_home"],"dbs":["db_a"]}',11);
               INSERT INTO jobs VALUES('first_job','job_agent',1,'running','',NULL);"#);
    let epoch = env.run("owner", |_, s| Ok(s.cat.epoch)).unwrap();
    let ask = json!({"job":"first_job","version":11,"access":epoch});
    let check = |e: &Env, req: &J| job_access(&e.1, &e.2, req);
    check(&env, &ask).unwrap();
    for patch in [
        json!({"run":"unrelated"}),
        json!({"access":epoch+1}),
        json!({"version":10}),
        json!({"job":"absent"}),
    ] {
        let mut other = ask.clone();
        other.merge(patch);
        assert!(check(&env, &other).is_err());
    }
    env.sql("UPDATE jobs SET status='paused'");
    assert!(check(&env, &ask).is_err());
    env.sql("UPDATE jobs SET status='running'; UPDATE agents SET user='peer'");
    assert!(check(&env, &ask).is_err());
    env.sql("UPDATE agents SET user='owner'; UPDATE users SET disabled=1 WHERE id='owner'");
    assert!(check(&env, &ask).is_err());
    env.sql("UPDATE users SET disabled=0 WHERE id='owner'; UPDATE agents SET settings=json_set(settings,'$.needsReview',1)");
    assert!(check(&env, &ask).is_err());
    env.sql("UPDATE agents SET settings=json_remove(settings,'$.needsReview')");
    // Re-enabling an account does not make its prior permission epoch valid.
    assert_eq!(check(&env, &ask).unwrap_err().0, 409);
    let mut after = ask;
    after["access"] = env.run("owner", |_, s| Ok(s.cat.epoch)).unwrap().into();
    check(&env, &after).unwrap();
    env.sql("INSERT INTO ai_private VALUES('p_home'); UPDATE meta SET v=CAST(v AS INTEGER)+1 WHERE k='access'");
    after["access"] = env.run("owner", |_, s| Ok(s.cat.epoch)).unwrap().into();
    assert_eq!(check(&env, &after).unwrap_err().0, 403);
    // Automatic jobs also require FULL access on every source, not merely EDIT/VIEW.
    env.sql("DELETE FROM ai_private; INSERT INTO acl VALUES('p_home','peer',4); UPDATE agents SET user='peer' WHERE id='job_agent'");
    after["access"] = env.run("peer", |_, s| Ok(s.cat.epoch)).unwrap().into();
    assert_eq!(check(&env, &after).unwrap_err().0, 403);
    env.sql("UPDATE acl SET role=5 WHERE pid='p_home' AND subject='peer'");
    after["access"] = env.run("peer", |_, s| Ok(s.cat.epoch)).unwrap().into();
    check(&env, &after).unwrap();
}

#[test]
fn model_access_rechecks_shared_agent_membership_and_fixed_scope() {
    use crate::agent_guard::run_agent_access;
    let mut env = Env::new();
    env.sql(r#"INSERT INTO acl VALUES('p_home','peer',4),('p_other','peer',4);
               INSERT INTO agents VALUES('ag_fix','owner','Fixed','{"fixed":true,"allowEdits":false,"pages":["p_home"],"dbs":["db_a"],"members":["peer"]}',1);
               INSERT INTO agents VALUES('ag_open','owner','Open','{"fixed":false,"allowEdits":true,"pages":[],"dbs":[],"members":["peer"]}',1);"#);
    let peer = env.scope("peer");
    run_agent_access(
        &peer,
        &json!({"mode":"agent","agent":"ag_fix","pages":["p_home","row_a"],"dbs":["db_a"],"wholePage":"row_a"}),
    )
    .unwrap();
    run_agent_access(
        &peer,
        &json!({"mode":"chat","agent":"ag_open","pages":["p_other"],"dbs":[]}),
    )
    .unwrap();
    // Out-of-grant page or non-agent mode on a fixed agent fails closed.
    assert_eq!(
        run_agent_access(
            &peer,
            &json!({"mode":"agent","agent":"ag_fix","pages":["p_other"],"dbs":[]})
        )
        .unwrap_err()
        .0,
        403
    );
    assert_eq!(
        run_agent_access(
            &peer,
            &json!({"mode":"chat","agent":"ag_fix","pages":["p_home"],"dbs":[]})
        )
        .unwrap_err()
        .0,
        403
    );
    // Revoking membership or deleting the agent immediately blocks model_access.
    env.sql(
        r#"UPDATE agents SET settings=json_set(settings,'$.members',json('[]')) WHERE id='ag_fix'"#,
    );
    assert_eq!(
        run_agent_access(
            &env.scope("peer"),
            &json!({"mode":"agent","agent":"ag_fix","pages":["p_home"],"dbs":[]})
        )
        .unwrap_err()
        .0,
        403
    );
    env.sql("DELETE FROM agents WHERE id='ag_open'");
    assert_eq!(
        run_agent_access(
            &env.scope("peer"),
            &json!({"mode":"chat","agent":"ag_open","pages":["p_other"],"dbs":[]})
        )
        .unwrap_err()
        .0,
        403
    );
}
