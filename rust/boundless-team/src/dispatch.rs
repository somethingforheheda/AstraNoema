use crate::{
    admin,
    auth::{self, who},
    common::*,
    grants,
    http::App,
    oauth, preferences, projection,
    scope::Scope,
    sharing,
    site::*,
    social, store, workspaces,
};
// Only the ordinary page grant can resolve an old bookmark. Never turn a
// publish-only link into a guest credential for someone who knows a page ID.
fn guest_page(site: &Site, db: &Db, id: &str, result: &mut J) -> Result<()> {
    if !ident(id) {
        return Ok(());
    }
    let Some(grant) = maybe::<String>(db,
        "SELECT g.id FROM web_links g JOIN pages p ON p.id=g.pid JOIN users u ON u.id=g.creator
         WHERE g.pid=? AND g.expires>? AND g.creator=p.owner AND p.trash=0 AND u.disabled=0 AND u.kind IN ('owner','admin','member')",
        params![id,now()])? else {return Ok(());};
    let visitor = auth::Actor {
        id: "preview-anonymous".into(),
        kind: "anonymous".into(),
        share: grant.clone(),
        ..Default::default()
    };
    let scope = match Scope::new(site, db, visitor) {
        Ok(scope) => scope,
        Err(Problem(410, _)) => return Ok(()),
        Err(e) => return Err(e),
    };
    if !scope.hidden(id) && scope.role(id) == VIEW {
        let url = scalar::<Vec<u8>>(db, "SELECT url FROM web_links WHERE id=?", [grant])?;
        result["guestCode"] = site.decrypt(&url)?;
    }
    Ok(())
}

pub fn mode(app: &App, r: &Route, h: &HeaderMap, target: &str) -> Result<Response> {
    let site = app.reg.resolve(&r.ws)?;
    let cfg = &app.cfg;
    tx(&mut *site.db()?, false, |db| {
        let open = hdr(h, "x-boundless-open");
        let ordinary = target.is_empty()
            && r.link.is_empty()
            && hdr(h, "authorization").is_empty()
            && hdr(h, "x-actor").is_empty()
            && ident(open);
        let u = match who(cfg, &app.reg, r, h, db) {
            Ok(user) => user,
            Err(Problem(401 | 403, _)) if r.link.is_empty() => {
                let mut result = json!({"ready": !auth::eligible(db)?, "team": true, "lab": cfg.lab});
                crate::site_identity::mode(app, r, h, None, &mut result)?;
                if ordinary {
                    guest_page(&site, db, open, &mut result)?;
                }
                return Ok(Json(result).into_response());
            }
            Err(e) => return Err(e),
        };
        let mut result = json!({"app":"boundless-notes","mode":"private","authenticated":true,"team":true,"version":"2.0.0-local","partBytes":PART,"maxFile":cfg.max_file,"delta":true,"actor":u.info(),"public":u.public(),"lab":cfg.lab});
        result["aiEnabled"] = (cfg.socket.is_some() && !u.public()).into();
        if !u.public() && std::env::var("BOUNDLESS_YJS").as_deref() != Ok("0") {
            result["yProtocol"] = 1.into();
        }
        if !u.public() && crate::live::sharing_enabled() {
            result["sharedLive"] = 1.into();
        }
        if !u.public() && std::env::var("BOUNDLESS_STAGED_PAGES").as_deref() != Ok("0") {
            result["stagedPages"] = 1.into();
            result["bodySearch"] = 1.into();
        }
        crate::site_identity::mode(app, r, h, Some(&u), &mut result)?;
        if !r.link.is_empty() {
            let normal = Route {
                ws: r.ws.clone(),
                ..Default::default()
            };
            let mut headers = h.clone();
            headers.remove("x-actor");
            if let Ok(acc) = who(cfg, &app.reg, &normal, &headers, db) {
                let public = Scope::new(&site, db, u)?;
                result["checkAccount"] = true.into();
                let pid = if target.is_empty() {
                    public.link["pid"].s()
                } else {
                    target
                };
                if ident(pid) && public.role(pid) > 0 {
                    let personal = public.for_user(acc)?;
                    if !personal.hidden(pid) && personal.role(pid) > 0 {
                        result["accountPage"] = pid.into();
                    }
                }
            }
        } else if ident(target) {
            let scope = Scope::new(&site, db, u)?;
            result["pageAccess"] = J::Bool(!scope.hidden(target) && scope.role(target) > 0);
        } else if hdr(h, "authorization").is_empty()
            && !u.public()
            && (open == "~home" || ident(open))
        {
            let scope = Scope::new(&site, db, u)?;
            if let Some(page) = projection::opening(&scope, open)? {
                result["opening"] = page;
            } else if ordinary && (scope.hidden(open) || scope.role(open) == 0) {
                guest_page(&site, db, open, &mut result)?;
            }
        }
        Ok(Json(result).into_response())
    })
}
pub fn read(cmd: &str) -> bool {
    matches!(
        cmd,
        "portrait-photo"
            | "sync"
            | "page-bodies"
            | "page-matches"
            | "preview"
            | "public-preview"
            | "move-preview"
            | "sharing"
            | "my-access"
            | "members"
            | "history"
            | "discussion"
            | "status"
            | "directory"
            | "feed"
            | "me"
            | "activity"
            | "api-list"
            | "public-links"
            | "oauth-info"
            | "mcp-options"
            | "mcp-connections"
    )
}
pub fn auth_cmd(cmd: &str) -> bool {
    matches!(cmd, "login" | "setup" | "join" | "password")
}
fn social_cmd(cmd: &str) -> bool {
    matches!(
        cmd,
        "discussion"
            | "comment"
            | "reaction"
            | "edit-comment"
            | "delete-comment"
            | "resolve"
            | "review"
            | "watch"
            | "reminder"
            | "inbox"
    )
}
fn public_cmd(cmd: &str) -> bool {
    matches!(
        cmd,
        "sync"
            | "discussion"
            | "comment"
            | "reaction"
            | "edit-comment"
            | "delete-comment"
            | "resolve"
            | "nickname"
            | "commit"
            | "status"
            | "me"
    )
}
fn commit(app: &App, s: &Scope, mut m: J) -> Result<(Response, bool)> {
    let ai = m["aiWrite"] == true
        || matches!(
            m["label"].s(),
            "AI · 替换选区"
                | "AI · 插入内容"
                | "AI 自动填充"
                | "插入 AI 回复"
                | "更新 AI 区块"
                | "完成会议速记"
        );
    let saved = if m.get("yjs").is_some() {
        store::save_yjs(&app.live, s, &mut m, ai)?
    } else if ai {
        store::save_inline(&app.live, s, &mut m)?
    } else {
        store::save(s, &m, false)?
    };
    let mut extra = json!({"commit":saved.rev});
    if saved.duplicate {
        extra["duplicate"] = true.into();
        return Ok((projection::snapshot(s, &app.reg, &m, extra)?, false));
    }
    if let Some(name) = m["delta"].get("name") {
        workspaces::sync_name(&app.reg, s, name.s())?;
    }
    preferences::fire(s, "commit", &m)?;
    let updated = Scope::new(s.site, s.db, s.u.clone())?;
    Ok((projection::snapshot(&updated, &app.reg, &m, extra)?, true))
}
pub fn api(app: &App, r: &Route, h: &HeaderMap, m: J) -> Result<Response> {
    let site = app.reg.resolve(&r.ws)?;
    let reg = &app.reg;
    let cfg = &app.cfg;
    let cmd = m["action"].s().to_owned();
    let cmd = cmd.as_str();
    if auth_cmd(cmd) {
        let answer = auth::authenticate(cfg, reg, &site, r, h, &m)?;
        app.live
            .broadcast(if cmd == "password" { None } else { Some(&r.ws) }, "sync");
        return Ok(answer);
    }
    let mut changed = !read(cmd) && cmd != "sidebar-save";
    let accept = cmd == "review" && m["accept"].yes();
    let mut db = site.db()?;
    let mut res = tx(&mut db, !read(cmd) && cmd != "workspace-delete", |db| {
        let u = who(cfg, reg, r, h, db)?;
        need(!u.sid.starts_with("api:") && (!u.public() || public_cmd(cmd)))?;
        if matches!(
            cmd,
            "api-create" | "api-list" | "api-delete" | "mcp-connections" | "mcp-options"
                | "mcp-restrict" | "mcp-disconnect" | "mcp-review" | "oauth-info" | "oauth-decide"
        ) {
            ensure(r.primary(), 403, "请在主工作空间管理 API 和 MCP 连接")?;
        }
        let s = Scope::new(&site, db, u)?;
        let u = &s.u;
        let data = match cmd {
            "sync" => return projection::snapshot(&s, reg, &m, json!({})),
            "page-bodies" | "page-matches" => projection::page_bodies(&s, &m)?,
            "me" => projection::details(&s, reg)?,
            "commit" => {
                let (response, wrote) = commit(app, &s, m)?;
                changed = wrote;
                return Ok(response);
            }
            "history" => store::history(&s, &m)?,
            "workspace-create" => workspaces::create(reg, &s, &m)?,
            "workspace-update" => workspaces::update(reg, &s, &m)?,
            "workspace-delete" => workspaces::remove(reg, &app.runs, &s, &m)?,
            "portrait-save" | "portrait-photo" => preferences::portrait(reg, &s, cmd, &m)?,
            "notify-prefs" => {
                let out = social::update_prefs(&s, &m)?;
                workspaces::sync_account(reg, &site, db, u, cmd, None)?;
                out
            }
            "feed" => json!({"inbox":social::inbox(&s)?,"upcoming":social::upcoming(&s)?}),
            "sidebar-save" => preferences::sidebar(&s, &m)?,
            "nickname" => {
                need(u.public())?;
                db.execute(
                    "UPDATE users SET name=? WHERE id=?",
                    params![format!("访客·{}", text(&m["name"], 24, false)?), u.id],
                )?;
                json!({})
            }
            "invite" => auth::invite(&s, &m)?,
            "accept" => auth::accept(&s, &m)?,
            "public-links" => sharing::links(&s)?,
            "sharing" | "my-access" | "ai-policy" | "link" | "web-link" | "grant" | "inherit"
            | "move-space" | "transfer" | "rules" | "request" | "dismiss-request"
            | "make-private" | "preview" | "public-preview" | "move-preview" => {
                sharing::handle(&s, cmd, &m)?
            }
            "members" => admin::members(reg, &s)?,
            "activity" => {
                need(u.admin())?;
                json!({"entries":all(db,"SELECT log.action,log.stamp,users.name FROM log JOIN users ON users.id=log.user ORDER BY log.id DESC LIMIT 120",[])?})
            }
            "profile" | "disable" | "role" | "space" | "membership" | "request-space"
            | "dismiss-space" | "transfer-space" | "remove-space" | "join-space" | "leave"
            | "revoke-invite" | "revoke-session" => admin::manage(reg, &s, cmd, &m)?,
            "logout" => {
                db.execute("DELETE FROM sessions WHERE sid=?", [&u.sid])?;
                if !r.ws.is_empty() {
                    reg.primary
                        .db()?
                        .execute("DELETE FROM sessions WHERE sid=?", [&u.sid])?;
                }
                json!({})
            }
            "oauth-info" | "oauth-decide" => oauth::consent(cfg, &s, h, &m)?,
            "api-create" | "api-list" | "api-delete" => grants::api_keys(&s, cmd, &m)?,
            "mcp-review" => crate::review::resolve(&app.live, &s, &m)?,
            "mcp-connections" => {
                let mut out = grants::manage(cfg, &s, cmd, &m)?;
                out["activity"] = crate::review::activity(&s)?;
                out
            }
            "mcp-restrict" | "mcp-disconnect" | "mcp-options" => grants::manage(cfg, &s, cmd, &m)?,
            _ if social_cmd(cmd) => {
                let data = social::comments(&s, cmd, &m)?;
                if cmd == "comment" {
                    preferences::fire(&s, cmd, &m)?;
                }
                data
            }
            _ => return Err(err(404, "操作不存在")),
        };
        Ok(Json(data).into_response())
    })?;
    if cmd == "logout" {
        set_session(&mut res, cfg, &Route::default(), (String::new(), 0))?;
    }
    if !r.ws.is_empty() && matches!(cmd, "logout" | "workspace-delete") {
        set_session(&mut res, cfg, r, (String::new(), 0))?;
    }
    if changed {
        let workspace = if matches!(
            cmd,
            "portrait-save"
                | "profile"
                | "revoke-session"
                | "workspace-create"
                | "workspace-update"
                | "workspace-delete"
        ) {
            None
        } else {
            Some(r.ws.as_str())
        };
        if matches!(cmd, "portrait-save" | "profile") {
            app.live.broadcast(workspace, "portraits");
            app.live.broadcast(workspace, "presence");
        }
        if social_cmd(cmd) {
            app.live.broadcast(workspace, "discussion");
        }
        if !social_cmd(cmd) || accept {
            app.live.broadcast(workspace, "sync");
        }
    }
    Ok(res)
}
