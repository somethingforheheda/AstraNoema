//! Site login and explicit workspace enrollment. No principal, permission,
//! storage owner or destination URL is accepted from a registration form.
use crate::{
    auth::{self, Actor, Credentials},
    common::*,
    http::App,
    site::*,
    site_identity as identity, site_verification, workspaces,
};

fn reply(cfg: &Config, session: (String, i64), to: &str) -> Result<Response> {
    let mut body = json!({"ok":true});
    if !to.is_empty() {
        body["redirect"] = to.into();
    }
    let mut res = Json(body).into_response();
    set_session(&mut res, cfg, &Route::default(), session)?;
    Ok(res)
}

fn registered(db: &Db, id: &str) -> Result<Option<Credentials>> {
    Ok(db
        .query_row(
            "SELECT salt,verifier,scheme FROM site_accounts WHERE user_id=? AND disabled=0",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?)
}

pub fn login(
    cfg: &Config,
    reg: &Registry,
    route: &Route,
    h: &HeaderMap,
    m: &J,
    name: &str,
) -> Result<Option<Response>> {
    let mut db = reg.primary.db()?;
    let Some(id) = maybe::<String>(
        &db,
        "SELECT user_id FROM site_accounts WHERE username=?",
        [name],
    )?
    else {
        return Ok(None);
    };
    let key = auth::verify_key(registered(&db, &id)?, &m["password"])?;
    let (session, home) = tx(&mut db, true, |d| {
        identity::enabled(d, &id)?;
        need(registered(d, &id)?.as_ref() == Some(&key))?;
        let home = scalar::<String>(
            d,
            "SELECT home_workspace FROM site_accounts WHERE user_id=?",
            [&id],
        )?;
        Ok((auth::issue(d, &id, h, m["remember"].yes(), "")?, home))
    })?;
    let redirect = if route.primary() {
        format!("/w/{home}/")
    } else {
        String::new()
    };
    Ok(Some(reply(cfg, session, &redirect)?))
}

pub fn password(
    cfg: &Config,
    reg: &Registry,
    h: &HeaderMap,
    m: &J,
    u: &Actor,
) -> Result<Option<Response>> {
    let mut db = reg.primary.db()?;
    let Some(old) = registered(&db, &u.id)? else {
        return Ok(None);
    };
    let prior = auth::verify_key(Some(old), &m["old"])?;
    let c = auth::credentials(&m["password"])?;
    let session = tx(&mut db, true, |d| {
        let person = identity::identity(d, cfg, h)?.ok_or_else(denied)?;
        need(
            person["id"] == u.id
                && person["sid"] == u.sid
                && registered(d, &u.id)?.as_ref() == Some(&prior),
        )?;
        d.execute(
            "UPDATE site_accounts SET salt=?,verifier=?,scheme=? WHERE user_id=?",
            params![c.0, c.1, c.2, u.id],
        )?;
        d.execute("DELETE FROM sessions WHERE user=?", [&u.id])?;
        auth::issue(d, &u.id, h, false, "")
    })?;
    Ok(Some(reply(cfg, session, "")?))
}

fn open(db: &Db, cfg: &Config, h: &HeaderMap) -> Result<()> {
    ensure(
        identity::registration(db)? == "open" && !auth::eligible(db)?,
        403,
        "此站点未开放自主注册",
    )?;
    ensure(
        identity::identity(db, cfg, h)?.is_none(),
        409,
        "请先退出当前账号",
    )
}

fn register(app: &App, h: &HeaderMap, m: &J, peer: &str) -> Result<Response> {
    let primary = &app.reg.primary;
    let mut db = primary.db()?;
    let ok = tx(&mut db, true, |d| {
        open(d, &app.cfg, h)?;
        site_verification::consume(d, peer, m["challengeId"].s(), m["answer"].s())
    })?;
    ensure(ok, 422, "验证答案不正确或已过期，请换一题重试")?;
    let username = auth::username(&m["username"])?;
    let display = if m["name"].yes() {
        text(&m["name"], 36, false)?.trim()
    } else {
        let name = username.split('@').next().unwrap_or(&username);
        &name[..name.len().min(36)]
    };
    ensure(
        !display.is_empty() && !display.contains(['\n', '\r', '@']),
        400,
        "显示名称不可包含 @ 或换行",
    )?;
    // Password hashing holds neither the registry lock nor a workspace transaction.
    let c = auth::credentials(&m["password"])?;
    let id = uid();
    let home = workspaces::PendingHome::new(primary)?;
    let session = tx(&mut db, true, |d| {
        open(d, &app.cfg, h)?;
        ensure(!found(d,"SELECT 1 FROM site_accounts WHERE username=?1 UNION ALL SELECT 1 FROM users WHERE username=?1",[&username])?,409,"账号已存在")?;
        let stamp = now();
        d.execute("INSERT INTO site_accounts(user_id,username,name,salt,verifier,scheme,home_workspace,created) VALUES(?,?,?,?,?,?,?,?)",
            params![id,username,display,c.0,c.1,c.2,home.id,stamp])?;
        let title = "个人工作空间";
        home.initialize(
            |child| {
                child.execute(
                    "INSERT INTO users(id,username,name,kind,created) VALUES(?,?,?,'owner',?)",
                    params![id, username, display, stamp],
                )?;
                Ok(())
            },
            &id,
            title,
            "",
        )?;
        home.publish(d, &id, title, "")?;
        auth::issue(d, &id, h, m["remember"].yes(), "")
    })?;
    let to = home.finish();
    reply(&app.cfg, session, &to)
}

pub fn index(db: &Db, id: &str, ws: &str) -> Result<()> {
    need(found(db, "SELECT 1 FROM workspaces WHERE id=?", [ws])?)?;
    db.execute(
        "INSERT OR IGNORE INTO site_memberships(user_id,workspace) VALUES(?,?)",
        params![id, ws],
    )?;
    Ok(())
}

pub fn index_local(db: &Db, id: &str, username: &str, name: &str, created: i64) -> Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO site_local_accounts(user_id,username,name,created)
         SELECT ?1,?2,?3,?4 WHERE NOT EXISTS(SELECT 1 FROM users WHERE id=?1)
           AND NOT EXISTS(SELECT 1 FROM site_accounts WHERE user_id=?1)",
        params![id, username, name, created],
    )?;
    Ok(())
}

// Backfill local identities from older releases without importing their
// credentials or creating a primary workspace membership.
pub fn recover_local_accounts(reg: &Registry) -> Result<()> {
    let mut db = reg.primary.db()?;
    let candidates = all(&db, "SELECT DISTINCT workspace FROM site_memberships m
        JOIN workspaces w ON w.id=m.workspace
        WHERE NOT EXISTS (SELECT 1 FROM users WHERE id=m.user_id)
        AND NOT EXISTS (SELECT 1 FROM site_accounts WHERE user_id=m.user_id)
        AND NOT EXISTS (SELECT 1 FROM site_local_accounts WHERE user_id=m.user_id)
        UNION SELECT workspace FROM site_legacy_workspaces", [])?;
    for row in candidates {
        let wid = row["workspace"].s();
        let child = reg.resolve(wid)?;
        let users = all(&*child.db()?, "SELECT id,username,name,created FROM users
            WHERE kind!='anonymous' AND verifier IS NOT NULL", [])?;
        tx(&mut db, true, |p| {
            for user in &users {
                let id = user["id"].s();
                index_local(p, id, user["username"].s(), user["name"].s(), user["created"].n())?;
                index(p, id, wid)?;
            }
            Ok(())
        })?;
        reg.remove(wid)?;
    }
    Ok(())
}

fn revoke_child_shares(reg: &Registry, user: &str) -> Result<()> {
    // Never hold the primary write lock while waiting for a child database.
    // The committed ban already blocks resolution in every workspace.
    for row in all(&*reg.primary.db()?, "SELECT id FROM workspaces", [])? {
        let site = match reg.resolve(row["id"].s()) {
            Err(Problem(404, _)) => continue,
            other => other?,
        };
        tx(&mut *site.db()?, true, |db| {
            if crate::admin::revoke_shares(db, user)? > 0 {
                bump(db)?;
            }
            Ok(())
        })?;
    }
    Ok(())
}

fn accept(app: &App, h: &HeaderMap, m: &J) -> Result<J> {
    let wid = m["workspace"].as_str().ok_or_else(invalid)?;
    let invite = text(&m["invite"], 90, false)?;
    let mut p = app.reg.primary.db()?;
    let actor = identity::assert_actor(&p, &app.cfg, h)?;
    let target = app.reg.resolve(wid)?;
    let uid = actor["id"].s();
    let home = app.reg.resolve(actor["home"].s())?;
    let (profile, photo) = {
        let source = home.db()?;
        (workspaces::portable_preferences(&source, uid)?, workspaces::photo(&source, uid)?)
    };
    let apply = |db: &Db, principal: &J| {
        let row = auth::accept_site_user(
            &target,
            db,
            principal["id"].s(),
            principal["username"].s(),
            principal["name"].s(),
            invite,
        )?;
        if row["created"].yes() {
            set_prefs(db, uid, &profile)?;
            if let Some((version, png)) = &photo {
                db.execute(
                    "INSERT OR REPLACE INTO portrait_images(user,version,png) VALUES(?,?,?)",
                    params![uid, version, png],
                )?;
            }
        }
        let root = if wid.is_empty() {
            "/".to_string()
        } else {
            format!("/w/{wid}/")
        };
        let redirect = if ident(row["page"].s()) {
            format!("{root}#/{}", row["page"].s())
        } else {
            root
        };
        Ok(json!({"ok":true,"redirect":redirect}))
    };
    // Acquire the workspace lock first, as in ordinary account changes.
    // The registry entry is only a routing hint. A live membership is mandatory.
    if wid.is_empty() {
        tx(&mut p, true, |d| {
            apply(d, &identity::assert_actor(d, &app.cfg, h)?)
        })
    } else {
        tx(&mut *target.db()?, true, |child| {
            tx(&mut p, true, |d| {
                let u = identity::assert_actor(d, &app.cfg, h)?;
                let out = apply(child, &u)?;
                index(d, u["id"].s(), wid)?;
                Ok(out)
            })
        })
    }
}

pub fn api(app: &App, h: &HeaderMap, m: &J, peer: &str) -> Result<Response> {
    let primary = &app.reg.primary;
    let result = match m["action"].s() {
        "register" => return register(app, h, m, peer),
        "challenge" => tx(&mut *primary.db()?, true, |db| {
            open(db, &app.cfg, h)?;
            site_verification::challenge(db, peer)
        })?,
        "accept" => {
            let result = accept(app, h, m)?;
            app.live.broadcast(None, "sync");
            result
        }
        "storage-audit" => tx(&mut *primary.db()?, false, |db| {
            let person = identity::assert_actor(db, &app.cfg, h)?;
            ensure(ensure_keys(m, &["action"]), 422, "站点请求无效")?;
            crate::storage_quota::audit_storage(primary, db, person["id"].s())
        })?,
        action @ ("admin-overview"
        | "admin-storage-audit"
        | "admin-settings"
        | "admin-ban"
        | "admin-quota") => {
            let read = matches!(action, "admin-overview" | "admin-storage-audit");
            let out = tx(&mut *primary.db()?, !read, |db| {
                let principal =
                    identity::identity(db, &app.cfg, h)?.ok_or_else(|| err(401, "请重新登录"))?;
                let actor_id = hdr(h, "x-actor");
                ensure(
                    actor_id.is_empty() || actor_id == principal["id"].s(),
                    401,
                    "登录账号已切换，请重新加载",
                )?;
                need(principal["siteAdmin"].yes())?;
                let actor = auth::who(&app.cfg, &app.reg, &Route::default(), h, db)?;
                need(hdr(h, "x-actor") == actor.id && actor.kind == "owner")?;
                crate::site_admin::handle(primary, db, &actor, m)
            })?;
            if action == "admin-ban" {
                app.live.broadcast(None, "sync");
                if m["banned"] == true {
                    revoke_child_shares(&app.reg, m["user"].s())?;
                }
            }
            out
        }
        _ => return Err(invalid()),
    };
    Ok(Json(result).into_response())
}
