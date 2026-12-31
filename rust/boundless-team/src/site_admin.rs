//! Site policy and account metering. No notebook content is part of this API.
use crate::{auth::Actor, common::*, site::Site, storage_quota};

// A matching ID, not a username, links a site account with a primary invitation.
// Local workspace disables and site-wide bans have different scope.
const DIRECTORY: &str = "
WITH ids(id) AS (
    SELECT user_id FROM site_accounts UNION SELECT id FROM users WHERE kind!='anonymous'
    UNION SELECT user_id FROM site_local_accounts
), directory AS (
    SELECT i.id, COALESCE(a.username,u.username,l.username) AS username, COALESCE(a.name,u.name,l.name) AS name,
           COALESCE(a.created,u.created,l.created,0) AS created, COALESCE(u.kind='owner',0) AS admin,
           COALESCE(a.home_workspace<>'',0) AS registered, l.user_id IS NOT NULL AS local,
           (b.user_id IS NOT NULL OR COALESCE(a.home_workspace<>'' AND a.disabled<>0,0)) AS banned
    FROM ids i LEFT JOIN users u ON u.id=i.id
    LEFT JOIN site_accounts a ON a.user_id=i.id LEFT JOIN site_bans b ON b.user_id=i.id
    LEFT JOIN site_local_accounts l ON l.user_id=i.id
)
";
const MATCH: &str =
    "(?1='' OR instr(lower(d.username),lower(?1))>0 OR instr(lower(d.name),lower(?1))>0)";
const POLICY: &str =
    "SELECT registration,storage_bytes,file_bytes,workspace_limit FROM site_settings WHERE id=1";

fn number(value: &J, min: i64, max: i64) -> Result<i64> {
    value
        .as_i64()
        .filter(|v| (min..=max).contains(v))
        .ok_or_else(|| err(422, "数值超出范围"))
}

fn parse_quota(value: &J) -> Result<[i64; 3]> {
    ensure(
        value.entries().len() == 3
            && ensure_keys(value, &["storageBytes", "fileBytes", "workspaceLimit"]),
        422,
        "请完整填写配额",
    )?;
    Ok([
        number(&value["storageBytes"], 0, 1 << 50)?,
        number(&value["fileBytes"], 0, 1 << 50)?,
        number(&value["workspaceLimit"], 0, 100_000)?,
    ])
}

fn quota(row: &J) -> J {
    json!({"storageBytes":row["storage_bytes"],"fileBytes":row["file_bytes"],"workspaceLimit":row["workspace_limit"]})
}

fn overview(primary: &Site, db: &Db, m: &J) -> Result<J> {
    let offset = m
        .get("offset")
        .map(|v| number(v, 0, (1 << 53) - 1))
        .transpose()?
        .unwrap_or(0);
    let limit = m
        .get("limit")
        .map(|v| number(v, 1, 100))
        .transpose()?
        .unwrap_or(25);
    let query = m
        .get("query")
        .map(|v| text(v, 128, true))
        .transpose()?
        .unwrap_or("")
        .trim();
    let policy = one(db, POLICY, [])?.ok_or_else(|| err(503, "站点设置不可用"))?;
    let defaults = quota(&policy);
    let stats_sql = format!("{DIRECTORY}
        SELECT COUNT(*) AS users, COALESCE(SUM(banned),0) AS banned, COALESCE(SUM({MATCH}),0) AS total,
               (SELECT COUNT(*)+1 FROM workspaces) AS workspaces FROM directory d");
    let counts = one(db, &stats_sql, [query])?.ok_or_else(internal)?;
    // Include stores whose original owner is only known in a secondary workspace.
    let usage = storage_quota::usage_all(&primary.root, db)?;
    let (mut used_total, mut partial_total) = (0u64, 0u64);
    for (used, partial) in usage.values() {
        used_total = used_total.checked_add(*used).ok_or_else(internal)?;
        partial_total = partial_total.checked_add(*partial).ok_or_else(internal)?;
    }
    let stats = json!({
        "users":counts["users"],"banned":counts["banned"],
        "active":counts["users"].n()-counts["banned"].n(),"workspaces":counts["workspaces"],
        "usedBytes":used_total,"partialBytes":partial_total
    });
    let page_sql = format!(
        "{DIRECTORY}
        SELECT d.*, q.storage_bytes, q.file_bytes, q.workspace_limit,
               (SELECT COUNT(*) FROM workspaces w WHERE w.owner=d.id)
               + (d.id=(SELECT id FROM users WHERE kind='owner' ORDER BY rowid LIMIT 1)) AS owned
        FROM directory d LEFT JOIN site_quotas q ON q.user_id=d.id
        WHERE {MATCH} ORDER BY d.created DESC,d.id LIMIT ?2 OFFSET ?3"
    );
    let mut users = Vec::new();
    for row in all(db, &page_sql, params![query, limit, offset])? {
        let (used, partial) = usage.get(row["id"].s()).copied().unwrap_or_default();
        let custom = !row["storage_bytes"].is_null();
        let limits = if custom {
            quota(&row)
        } else if row["registered"].yes() || row["local"].yes() {
            defaults.clone()
        } else {
            json!({"storageBytes":0,"fileBytes":0,"workspaceLimit":0})
        };
        users.push(json!({
            "id":row["id"],"username":row["username"],"name":row["name"],"created":row["created"],
            "siteAdmin":row["admin"].yes(),"registered":row["registered"].yes(),"banned":row["banned"].yes(),
            "workspaces":row["owned"],"usedBytes":used,"partialBytes":partial,
            "quota":limits,"customQuota":custom
        }));
    }
    Ok(json!({
        "registration":policy["registration"],"defaults":defaults,"stats":stats,
        "total":counts["total"],"offset":offset,"limit":limit,"users":users
    }))
}

fn settings(db: &Db, m: &J) -> Result<()> {
    ensure(
        m.get("registration").is_some() || m.get("defaults").is_some(),
        422,
        "请指定要修改的站点设置",
    )?;
    let mode = m.get("registration").map(ValueExt::s);
    if let Some(mode) = mode {
        ensure(
            matches!(mode, "closed" | "invite" | "open"),
            422,
            "注册方式无效",
        )?;
    }
    let [storage, file, spaces] = match m.get("defaults") {
        Some(value) => parse_quota(value)?.map(Some),
        None => [None; 3],
    };
    let changed = db.execute(
        "UPDATE site_settings SET registration=COALESCE(?,registration),
         storage_bytes=COALESCE(?,storage_bytes),file_bytes=COALESCE(?,file_bytes),
         workspace_limit=COALESCE(?,workspace_limit) WHERE id=1",
        params![mode, storage, file, spaces],
    )?;
    ensure(changed == 1, 503, "站点设置不可用")
}

fn update_quota(db: &Db, target: &str, m: &J) -> Result<()> {
    let limit = m.get("quota").ok_or_else(|| err(422, "请指定账号配额"))?;
    if limit.is_null() {
        db.execute("DELETE FROM site_quotas WHERE user_id=?", [target])?;
    } else {
        let [storage, file, spaces] = parse_quota(limit)?;
        db.execute("INSERT INTO site_quotas(user_id,storage_bytes,file_bytes,workspace_limit) VALUES(?,?,?,?)
                    ON CONFLICT(user_id) DO UPDATE SET storage_bytes=excluded.storage_bytes,
                    file_bytes=excluded.file_bytes,workspace_limit=excluded.workspace_limit",
                    params![target,storage,file,spaces])?;
    }
    Ok(())
}

fn ban(db: &Db, target: &str, banned: bool) -> Result<()> {
    ensure(
        !found(
            db,
            "SELECT 1 FROM users WHERE id=? AND kind='owner'",
            [target],
        )?,
        403,
        "不能封禁站点管理员",
    )?;
    if banned {
        db.execute(
            "INSERT OR IGNORE INTO site_bans(user_id,stamp) VALUES(?,?)",
            params![target, now()],
        )?;
        if crate::admin::revoke_shares(db, target)? > 0 {
            bump(db)?;
        }
        for table in [
            "sessions",
            "oauth_codes",
            "oauth_tokens",
            "mcp_grants",
            "apikeys",
        ] {
            db.execute(&format!("DELETE FROM {table} WHERE user=?"), [target])?;
        }
    } else {
        db.execute("DELETE FROM site_bans WHERE user_id=?", [target])?;
    }
    db.execute(
        "UPDATE site_accounts SET disabled=? WHERE user_id=? AND home_workspace<>''",
        params![banned, target],
    )?;
    Ok(())
}

/// The caller opens the primary transaction and authenticates the browser.
pub fn handle(primary: &Site, db: &Db, u: &Actor, m: &J) -> Result<J> {
    need(
        primary.id.is_empty()
            && !db.is_autocommit()
            && u.kind == "owner"
            && u.share.is_empty()
            && !u.sid.is_empty()
            && !u.sid.starts_with("api:"),
    )?;
    let path = db.path().ok_or_else(denied)?;
    need(Path::new(path).canonicalize()? == primary.root.join("team.sqlite3").canonicalize()?)?;
    need(found(
        db,
        "SELECT 1 FROM users u JOIN sessions s ON s.user=u.id
         WHERE u.id=? AND u.kind='owner' AND u.disabled=0 AND s.sid=? AND s.expires>? AND s.share=''
         AND NOT EXISTS (SELECT 1 FROM site_bans WHERE user_id=u.id)
         AND NOT EXISTS (SELECT 1 FROM site_accounts WHERE user_id=u.id AND disabled<>0)",
        params![u.id, u.sid, now()],
    )?)?;
    let action = m["action"].s();
    let fields: &[&str] = match action {
        "admin-overview" => &["action", "offset", "limit", "query"],
        "admin-settings" => &["action", "registration", "defaults"],
        "admin-quota" => &["action", "user", "quota"],
        "admin-storage-audit" => &["action", "user"],
        "admin-ban" => &["action", "user", "banned"],
        _ => return Err(err(422, "站点请求无效")),
    };
    ensure(ensure_keys(m, fields), 422, "站点请求无效")?;
    if action == "admin-overview" {
        return overview(primary, db, m);
    }
    let mut target = "";
    let mut label = action;
    if action == "admin-settings" {
        settings(db, m)?;
    } else {
        target = m["user"].s();
        ensure(ident(target), 422, "账号无效")?;
        ensure(
            found(
                db,
                "SELECT 1 FROM users WHERE id=?1 AND kind!='anonymous' UNION ALL
             SELECT 1 FROM site_accounts WHERE user_id=?1 UNION ALL
             SELECT 1 FROM site_local_accounts WHERE user_id=?1 LIMIT 1",
                [target],
            )?,
            404,
            "账号不存在",
        )?;
        if action == "admin-storage-audit" {
            return storage_quota::audit_storage(primary, db, target);
        }
        if action == "admin-quota" {
            update_quota(db, target, m)?;
        } else {
            let banned = m["banned"]
                .as_bool()
                .ok_or_else(|| err(422, "请选择账号状态"))?;
            ban(db, target, banned)?;
            if !banned {
                label = "admin-unban";
            }
        }
    }
    audit(db, &u.id, label, target)?;
    Ok(json!({"ok":true}))
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Temp(PathBuf);
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn setup() -> Result<(Temp, Site, Actor)> {
        let tmp = Temp(std::env::temp_dir().join(format!("site-admin-{}", uid())));
        let site = Site::open(tmp.0.clone(), String::new(), true)?;
        let db = site.db()?;
        db.execute_batch(include_str!("site_registry.sql"))?;
        db.execute_batch("
            INSERT INTO users(id,username,name,kind,created,disabled) VALUES
             ('root','owner','Owner','owner',10,0), ('co','co','Co','owner',11,0),
             ('staff','staff','Staff','admin',12,0), ('old','old','Existing','member',13,1),
             ('invited','alias','Alias','member',14,0), ('anon','visitor','Anonymous','anonymous',15,0);
            INSERT INTO site_accounts(user_id,username,name,salt,verifier,scheme,home_workspace,created) VALUES
             ('invited','registered','一号用户',randomblob(16),randomblob(32),'test','first',30),
             ('fresh','new_user','二号用户',randomblob(16),randomblob(32),'test','second',40),
             ('old','old','Existing',randomblob(16),randomblob(32),'test','',13);
            INSERT INTO acl(pid,subject,role) VALUES ('private','invited',2),('private','old',3);
            INSERT INTO membership(space,user,role) VALUES ('original','old',4);
        ")?;
        let mut u = crate::auth::account(&db, "root")?;
        u.sid = uid();
        db.execute(
            "INSERT INTO sessions(sid,user,expires) VALUES(?,'root',?)",
            params![u.sid, now() + 60_000],
        )?;
        Ok((tmp, site, u))
    }

    fn run(site: &Site, u: &Actor, m: J) -> Result<J> {
        let mut db = site.db()?;
        tx(&mut db, m["action"] != "admin-overview", |db| {
            handle(site, db, u, &m)
        })
    }

    #[test]
    fn owner_requires_live_root_session_and_root_database() -> Result<()> {
        let (_tmp, site, u) = setup()?;
        let cmd = json!({"action":"admin-settings","registration":"open"});
        let mut spoof = u.clone();
        spoof.id = "staff".into();
        assert_eq!(run(&site, &spoof, cmd.clone()).unwrap_err().0, 403);
        spoof = u.clone();
        spoof.sid = uid();
        assert_eq!(run(&site, &spoof, cmd.clone()).unwrap_err().0, 403);
        spoof = u.clone();
        spoof.kind = "anonymous".into();
        assert_eq!(run(&site, &spoof, cmd.clone()).unwrap_err().0, 403);
        let child = Site::open(site.root.join("workspaces/first"), "first".into(), true)?;
        assert_eq!(run(&child, &u, cmd.clone()).unwrap_err().0, 403);
        assert_eq!(
            tx(&mut *child.db()?, false, |db| handle(&site, db, &u, &cmd))
                .unwrap_err()
                .0,
            403
        );
        let db = site.db()?;
        db.execute("UPDATE users SET disabled=1 WHERE id='root'", [])?;
        assert_eq!(run(&site, &u, cmd.clone()).unwrap_err().0, 403);
        db.execute("UPDATE users SET disabled=0 WHERE id='root'", [])?;
        db.execute("DELETE FROM sessions WHERE user='root'", [])?;
        assert_eq!(run(&site, &u, cmd).unwrap_err().0, 403);
        assert_eq!(
            scalar::<String>(&db, "SELECT registration FROM site_settings WHERE id=1", [])?,
            "invite"
        );
        Ok(())
    }

    #[test]
    fn global_counts_do_not_change_with_search_or_page() -> Result<()> {
        let (_tmp, site, u) = setup()?;
        let db = site.db()?;
        for (wid, owner, size) in [
            ("first", "invited", 17),
            ("extra", "invited", 27),
            ("legacy", "secondary", 9),
        ] {
            let child = Site::open(site.root.join("workspaces").join(wid), wid.into(), true)?;
            let files = child.root.join("files");
            connect(&files.join("notebook.sqlite3"))?.execute(
                "INSERT INTO assets VALUES(?,'file',0,?,'private-name')",
                params![uid(), size],
            )?;
            db.execute(
                "INSERT INTO workspaces(id,name,owner,created) VALUES(?,'private-space',?,1)",
                params![wid, owner],
            )?;
            if wid == "first" {
                let folder = files.join("uploads/invited");
                std::fs::create_dir_all(&folder)?;
                std::fs::write(folder.join(format!("{}.part", "a".repeat(64))), b"partial")?;
            }
        }
        let page = run(
            &site,
            &u,
            json!({"action":"admin-overview","query":"用户","offset":1,"limit":1}),
        )?;
        assert_eq!(
            page["stats"],
            json!({"users":6,"active":6,"banned":0,"workspaces":4,"usedBytes":53,"partialBytes":7})
        );
        assert_eq!(page["total"], 2);
        assert_eq!(
            page["users"],
            json!([{"id":"invited","username":"registered","name":"一号用户","created":30,
            "registered":true,"siteAdmin":false,"banned":false,"workspaces":2,"usedBytes":44,"partialBytes":7,
            "quota":{"storageBytes":524288000,"fileBytes":104857600,"workspaceLimit":3},"customQuota":false}])
        );
        let full = run(&site, &u, json!({"action":"admin-overview"}))?;
        assert_eq!(full["stats"], page["stats"]);
        assert_eq!(full["users"].items().len(), 6);
        assert!(!full.to_string().contains("private-"));
        assert_eq!(
            run(&site, &u, json!({"action":"admin-overview","query":"%"}))?["total"],
            0
        );
        Ok(())
    }

    #[test]
    fn quotas_are_explicit_and_invalid_updates_leave_policy_intact() -> Result<()> {
        let (_tmp, site, u) = setup()?;
        let free = json!({"storageBytes":0,"fileBytes":0,"workspaceLimit":0});
        let maximum =
            json!({"storageBytes":1u64<<50,"fileBytes":1u64<<50,"workspaceLimit":100_000});
        for bad in [
            json!({"action":"admin-settings","registration":"bad"}),
            json!({"action":"admin-settings","registration":"open","defaults":{"fileBytes":1.5}}),
            json!({"action":"admin-quota","user":"old","quota":{"storageBytes":-1,"fileBytes":0,"workspaceLimit":0}}),
            json!({"action":"admin-quota","user":"old"}),
            json!({"action":"admin-ban","user":"old","banned":1}),
            json!({"action":"admin-overview","actor":"root"}),
            json!({"action":"admin-overview","limit":101}),
        ] {
            assert_eq!(run(&site, &u, bad).unwrap_err().0, 422);
        }
        assert_eq!(
            run(&site, &u, json!({"action":"admin-overview"}))?["registration"],
            "invite"
        );
        run(
            &site,
            &u,
            json!({"action":"admin-settings","registration":"open","defaults":maximum}),
        )?;
        run(
            &site,
            &u,
            json!({"action":"admin-quota","user":"fresh","quota":free}),
        )?;
        run(
            &site,
            &u,
            json!({"action":"admin-quota","user":"root","quota":maximum}),
        )?;
        let full = run(&site, &u, json!({"action":"admin-overview"}))?;
        for item in full["users"].items() {
            let id = item["id"].s();
            assert_eq!(item["customQuota"], matches!(id, "fresh" | "root"));
            assert_eq!(
                item["quota"],
                if matches!(id, "invited" | "root") {
                    &maximum
                } else {
                    &free
                }
                .clone()
            );
        }
        run(
            &site,
            &u,
            json!({"action":"admin-quota","user":"fresh","quota":null}),
        )?;
        let after = run(
            &site,
            &u,
            json!({"action":"admin-overview","query":"new_user"}),
        )?;
        assert_eq!(after["users"][0]["quota"], maximum);
        assert_eq!(after["users"][0]["customQuota"], false);
        Ok(())
    }

    #[test]
    fn ban_is_global_without_rewriting_local_permissions_or_restoring_credentials() -> Result<()> {
        let (_tmp, site, u) = setup()?;
        for (id, code) in [("root", 403), ("co", 403), ("anon", 404), ("missing", 404)] {
            assert_eq!(
                run(
                    &site,
                    &u,
                    json!({"action":"admin-ban","user":id,"banned":true})
                )
                .unwrap_err()
                .0,
                code
            );
        }
        let db = site.db()?;
        for id in ["old", "invited", "fresh", "staff"] {
            db.execute(
                "INSERT INTO sessions(sid,user,expires) VALUES(?,?,?)",
                params![uid(), id, now() + 60_000],
            )?;
            db.execute(
                "INSERT INTO apikeys(hash,user) VALUES(?,?)",
                params![uid(), id],
            )?;
            db.execute("INSERT INTO mcp_grants(id,user,name,client,grant_json,created) VALUES(?,?,'n','c','{}',1)",params![uid(),id])?;
            db.execute("INSERT INTO oauth_codes(hash,client,redirect,user,connection,resource,challenge,expires)
                      VALUES(?,'c','r',?,?,'r','c',?)",params![uid(),id,uid(),now()+60_000])?;
            db.execute("INSERT INTO oauth_tokens(access,refresh,user,client,connection,resource,expires,deadline)
                      VALUES(?,?,?,'c',?,'r',?,?)",params![uid(),uid(),id,uid(),now()+60_000,now()+90_000])?;
        }
        for id in ["old", "invited", "fresh"] {
            for banned in [true, false] {
                assert_eq!(
                    run(
                        &site,
                        &u,
                        json!({"action":"admin-ban","user":id,"banned":banned})
                    )?,
                    json!({"ok":true})
                );
                assert_eq!(
                    found(&db, "SELECT 1 FROM site_bans WHERE user_id=?", [id])?,
                    banned
                );
                assert_eq!(
                    scalar::<bool>(
                        &db,
                        "SELECT disabled FROM site_accounts WHERE user_id=?",
                        [id]
                    )?,
                    banned && id != "old"
                );
                for table in [
                    "sessions",
                    "apikeys",
                    "oauth_tokens",
                    "oauth_codes",
                    "mcp_grants",
                ] {
                    let sql = format!("SELECT 1 FROM {table} WHERE user=?");
                    assert!(!found(&db, &sql, [id])?);
                    assert!(found(&db, &sql, ["staff"])?);
                }
            }
        }
        assert!(scalar::<bool>(
            &db,
            "SELECT disabled FROM users WHERE id='old'",
            []
        )?);
        assert_eq!(scalar::<i64>(&db, "SELECT COUNT(*) FROM acl", [])?, 2);
        assert_eq!(
            scalar::<i64>(&db, "SELECT COUNT(*) FROM membership", [])?,
            1
        );
        Ok(())
    }
}
