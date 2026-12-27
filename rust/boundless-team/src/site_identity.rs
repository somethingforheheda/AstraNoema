//! A site session identifies a person. Workspace privileges always come from
//! that workspace's own enabled user row, looked up by immutable id.
use crate::{
    auth::{self, Actor},
    common::*,
    http::App,
    site::*,
};

pub fn registration(db: &Db) -> Result<String> {
    scalar(db, "SELECT registration FROM site_settings WHERE id=1", [])
}

pub fn enabled(db: &Db, id: &str) -> Result<()> {
    ensure(!found(db,"SELECT 1 FROM site_bans WHERE user_id=?1 UNION ALL SELECT 1 FROM site_accounts WHERE user_id=?1 AND disabled!=0",[id])?,401,"账号不可用")
}

pub fn identity(db: &Db, cfg: &Config, h: &HeaderMap) -> Result<Option<J>> {
    let token = cookie(h, &cookie_id(cfg, ""));
    if token.is_empty() || h.contains_key("authorization") {
        return Ok(None);
    }
    one(
        db,
        "SELECT s.user AS id,s.sid,
        COALESCE(a.username,u.username) AS username,COALESCE(a.name,u.name) AS name,
        a.home_workspace AS home, u.kind='owner' AND u.disabled=0 AS siteAdmin
        FROM sessions s LEFT JOIN site_accounts a ON a.user_id=s.user
        LEFT JOIN users u ON u.id=s.user
        WHERE s.sid=? AND s.expires>? AND s.share=''
          AND (a.disabled=0 OR (a.user_id IS NULL AND u.disabled=0 AND u.kind!='anonymous'))
          AND NOT EXISTS (SELECT 1 FROM site_bans WHERE user_id=s.user)",
        params![digest(token), now()],
    )
}

pub fn assert_actor(db: &Db, cfg: &Config, h: &HeaderMap) -> Result<J> {
    let person = identity(db, cfg, h)?.ok_or_else(|| err(401, "请重新登录"))?;
    ensure(
        hdr(h, "x-actor") == person["id"].s(),
        401,
        "登录账号已切换，请重新加载",
    )?;
    Ok(person)
}

pub fn mode(app: &App, r: &Route, h: &HeaderMap, actor: Option<&Actor>, out: &mut J) -> Result<()> {
    let db = app.reg.primary.db()?;
    out["registration"] = registration(&db)?.into();
    if actor.is_some() {
        let limit = crate::storage_quota::file_limit(&app.reg.primary, &*app.reg.resolve(&r.ws)?)?;
        if limit > 0 {
            out["maxFile"] = if app.cfg.max_file == 0 {
                limit
            } else {
                limit.min(app.cfg.max_file)
            }
            .into();
        }
    }
    if !r.link.is_empty() {
        return Ok(());
    }
    if let Some(person) = identity(&db, &app.cfg, h)? {
        let id = person["id"].s();
        if actor.is_some_and(|u| u.id != id)
            || (!hdr(h, "x-actor").is_empty() && hdr(h, "x-actor") != id)
        {
            return Ok(());
        }
        out["siteActor"] = json!({"id":id,"name":person["name"],"username":person["username"]});
        if person["siteAdmin"].yes() {
            out["siteAdmin"] = true.into();
        }
        if ident(person["home"].s()) {
            out["siteHome"] = format!("/w/{}/", person["home"].s()).into();
        }
    }
    Ok(())
}

// Keep independent (pre-registry) workspace logins working. A self-registered
// session takes precedence over stale per-workspace cookies on the same device.
pub fn child_actor(
    cfg: &Config,
    reg: &Registry,
    h: &HeaderMap,
    db: &Db,
    token: &str,
) -> Result<Actor> {
    let p = reg.primary.db()?;
    let person = identity(&p, cfg, h)?;
    if person.as_ref().is_none_or(|a| a["home"].s().is_empty()) {
        match auth::identify(db, token, "") {
            Ok(u) => {
                enabled(&p, &u.id)?;
                if let Some(cut) = maybe::<i64>(
                    &p,
                    "SELECT stamp FROM site_session_floors WHERE user_id=?",
                    [&u.id],
                )? {
                    ensure(
                        found(
                            db,
                            "SELECT 1 FROM sessions WHERE sid=? AND issued>?",
                            params![u.sid, cut],
                        )?,
                        401,
                        "请重新登录",
                    )?;
                }
                return Ok(u);
            }
            Err(Problem(401, _)) => {}
            Err(e) => return Err(e),
        }
    }
    let root = person.ok_or_else(|| err(401, "请先登录"))?;
    let row =
        auth::actor_by_id(db, root["id"].s())?.ok_or_else(|| err(401, "请先登录此工作空间"))?;
    Ok(Actor::from_row(&row, root["sid"].s().into()))
}

pub fn allow_join(db: &Db, username: &str) -> Result<()> {
    ensure(
        registration(db)? != "closed",
        403,
        "站点已关闭新账号注册，请使用已有账号接受邀请",
    )?;
    ensure(
        !found(
            db,
            "SELECT 1 FROM site_accounts WHERE username=?",
            [username],
        )?,
        409,
        "账号已存在，请使用已有账号登录并接受邀请",
    )
}
