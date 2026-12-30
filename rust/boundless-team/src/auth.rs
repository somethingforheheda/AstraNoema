//! Identity comes from the selected workspace and a live database session.
//! Browser cookies, temporary visitors, CLI keys and OAuth bearers are disjoint.
use crate::{common::*, scope::Scope, site::*};
use rand::{rngs::OsRng, RngCore};
use subtle::ConstantTimeEq;

#[derive(Clone, Debug, Default)]
pub struct Actor {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub sid: String,
    pub share: String,
    pub portrait: String,
}
impl Actor {
    pub fn public(&self) -> bool {
        self.kind == "anonymous"
    }
    pub fn member(&self) -> bool {
        member(&self.kind)
    }
    pub fn admin(&self) -> bool {
        matches!(self.kind.as_str(), "owner" | "admin")
    }
    pub fn info(&self) -> J {
        let mut v = json!({"id":self.id,"name":self.name,"kind":self.kind});
        if !self.portrait.is_empty() {
            v["portrait"] = self.portrait.clone().into();
        }
        v
    }
    pub(crate) fn from_row(row: &J, sid: String) -> Self {
        let id = row["id"].s().to_string();
        let portrait = if row["kind"] == "anonymous" {
            guest_art(&id)
        } else {
            row["portrait"].s().to_owned()
        };
        Self {
            id,
            name: row["name"].s().to_owned(),
            kind: row["kind"].s().to_owned(),
            sid,
            share: row["share"].s().to_owned(),
            portrait,
        }
    }
}
pub fn username(v: &J) -> Result<String> {
    let name = text(v, 48, false)?.trim().to_lowercase();
    ensure(
        (2..=48).contains(&name.len())
            && name.as_bytes()[0].is_ascii_alphanumeric()
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._@+-".contains(&b)),
        422,
        "账号需 2 到 48 位，可用英文、数字、点、下划线及 @",
    )?;
    Ok(name)
}
fn enabled_account(db: &Db, id: &str) -> Result<Option<Actor>> {
    let user = one(
        db,
        "SELECT id,name,kind,json_extract(prefs,'$.portrait') AS portrait
         FROM users WHERE id=? AND disabled=0",
        [id],
    )?;
    Ok(user.map(|u| Actor::from_row(&u, String::new())))
}

pub fn account(db: &Db, id: &str) -> Result<Actor> {
    enabled_account(db, id)?.ok_or_else(|| err(401, "登录已过期"))
}

// The target of a sharing operation is not the authenticated sender.
pub fn sharing_target(db: &Db, id: &str) -> Result<Actor> {
    enabled_account(db, id)?.ok_or_else(|| err(403, DENY))
}

pub fn resolve_link(db: &Db, code: &str) -> Result<J> {
    let closed = || err(410, "分享链接已关闭或过期");
    if !ident(code) {
        return Err(closed());
    }
    one(db,"SELECT id,creator,pid,role,children,records,uploads,expires,created FROM access_links WHERE hash=? AND expires>?",params![digest(code),now()])?.ok_or_else(closed)
}
pub fn identify(db: &Db, token: &str, link: &str) -> Result<Actor> {
    let shared = if link.is_empty() {
        None
    } else {
        Some(resolve_link(db, link)?)
    };
    ensure(!token.is_empty(), 401, "请先登录")?;
    let sid = digest(token);
    let user=one(db,"SELECT u.id,u.name,u.kind,s.share,json_extract(u.prefs,'$.portrait') AS portrait FROM sessions s JOIN users u ON u.id=s.user WHERE sid=? AND expires>? AND u.disabled=0",params![sid,now()])?.ok_or_else(||err(401,"请重新登录"))?;
    let u = Actor::from_row(&user, sid);
    if let Some(s) = shared {
        ensure(u.public() && s["id"] == u.share, 401, "此分享会话已经结束")?;
    } else {
        ensure(!u.public() && u.share.is_empty(), 401, "请重新登录")?;
    }
    Ok(u)
}
pub fn actor_by_id(db: &Db, id: &str) -> Result<Option<J>> {
    one(db,"SELECT id,kind,name,json_extract(prefs,'$.portrait') AS portrait FROM users WHERE id=? AND disabled=0 AND kind!='anonymous'",[id])
}
pub fn who(cfg: &Config, reg: &Registry, r: &Route, h: &HeaderMap, db: &Db) -> Result<Actor> {
    let auth = hdr(h, "authorization");
    if !auth.is_empty() {
        need(r.primary() && auth.starts_with("Bearer ") && hdr(h, "origin").is_empty())?;
        let sid = digest(&auth[7..]);
        let a = one(
            db,
            "SELECT user,scope FROM apikeys WHERE hash=? AND expires>?",
            params![sid, now()],
        )?
        .ok_or_else(|| err(401, "凭据无效或已到期"))?;
        let mut u = account(db, a["user"].s())?;
        need(u.member())?;
        crate::site_identity::enabled(db, &u.id)?;
        u.sid = format!("api:{}:{sid}", a["scope"].n());
        return Ok(u);
    }
    let t = cookie(h, &cookie_id(cfg, &r.scope()));
    let u = if !r.ws.is_empty() && r.link.is_empty() {
        crate::site_identity::child_actor(cfg, reg, h, db, t)?
    } else {
        let actor = identify(db, t, &r.link)?;
        if r.primary() {
            crate::site_identity::enabled(db, &actor.id)?;
        }
        actor
    };
    let id = hdr(h, "x-actor");
    ensure(
        id.is_empty() || id == u.id,
        401,
        "登录账号已切换，请重新加载",
    )?;
    Ok(u)
}
pub fn issue(
    db: &Db,
    id: &str,
    h: &HeaderMap,
    remember: bool,
    share: &str,
) -> Result<(String, i64)> {
    let stamp = now();
    let value = token(32);
    let ttl = if !share.is_empty() {
        DAY * 2
    } else if remember {
        30 * DAY
    } else {
        DAY / 2
    };
    db.execute("DELETE FROM sessions WHERE expires<=?", [stamp])?;
    db.execute(
        "INSERT INTO sessions VALUES(?,?,?,?,?,?)",
        params![
            digest(&value),
            id,
            stamp + ttl,
            stamp,
            share,
            short(hdr(h, "user-agent"), 150)
        ],
    )?;
    Ok((value, ttl))
}
pub fn visit(
    cfg: &Config,
    site: &Site,
    r: &Route,
    h: &HeaderMap,
    db: &Db,
) -> Result<Option<(String, i64)>> {
    let link = resolve_link(db, &r.link)?;
    let value = cookie(h, &cookie_id(cfg, &r.scope()));
    let (u, sess) = match identify(db, value, &r.link) {
        Ok(a) => (a, None),
        Err(Problem(401, _)) => {
            let id = uid();
            let animal = [
                "海豚", "小熊", "松鼠", "白鲸", "山雀", "考拉", "海獭", "小鹿", "云雀",
            ][rand::random::<usize>() % 9];
            db.execute(
                "INSERT INTO users(id,username,name,kind,created) VALUES(?,?,?,'anonymous',?)",
                params![
                    id,
                    format!("!{id}"),
                    format!("访客{}{}", animal, &id[..3]),
                    now()
                ],
            )?;
            let session = issue(db, &id, h, false, link["id"].s())?;
            (identify(db, &session.0, &r.link)?, Some(session))
        }
        Err(e) => return Err(e),
    };
    Scope::new(site, db, u)?;
    Ok(sess)
}
pub fn eligible(db: &Db) -> Result<bool> {
    Ok(!found(db, "SELECT 1 FROM users WHERE kind='owner'", [])?)
}
pub fn can_transfer_space(db: &Db, u: &Actor, owner: &str) -> Result<bool> {
    Ok(owner == u.id || u.kind == "owner" && !found(db,
        "SELECT 1 FROM users WHERE id=? AND disabled=0 AND kind IN ('member','admin','owner')", [owner])?)
}
pub fn manage_space(db: &Db, u: &Actor, id: &str) -> Result<bool> {
    let Some(space) = one(db, "SELECT owner,visibility FROM spaces WHERE id=?", [id])? else {
        return Ok(false);
    };
    Ok(u.member() && (can_transfer_space(db, u, space["owner"].s())?
        || u.admin() && space["visibility"] != "private"))
}
fn invitation(site: &Site, db: &Db, code: &J) -> Result<J> {
    let key = digest(text(code, 90, false)?);
    let inv = one(
        db,
        "SELECT * FROM invites WHERE hash=? AND expires>?",
        params![key, now()],
    )?
    .ok_or_else(|| err(410, "邀请已使用、失效或被撤回"))?;
    let user = account(db, inv["creator"].s())?;
    let pid = inv["pid"].s();
    if !pid.is_empty() {
        let s = Scope::new(site, db, user.clone())?;
        ensure(s.role(pid) == FULL && !s.hidden(pid), 410, "此页已停用邀请")?;
    }
    if inv["team"].yes() {
        need(manage_space(db, &user, inv["team"].s())?)?;
    }
    if inv["kind"] == "member" {
        need(user.admin())?;
    }
    Ok(inv)
}
fn apply_invite(db: &Db, inv: &J, id: &str) -> Result<()> {
    ensure(
        db.execute("DELETE FROM invites WHERE hash=?", [inv["hash"].s()])? == 1,
        410,
        "邀请已使用、失效或被撤回",
    )?;
    for (k,sql) in [("pid","INSERT INTO acl VALUES(?,?,?) ON CONFLICT(pid,subject) DO UPDATE SET role=MAX(role,excluded.role)"),("team","INSERT INTO membership VALUES(?,?,?) ON CONFLICT(space,user) DO UPDATE SET role=MAX(role,excluded.role)")]{
 if inv[k].yes(){db.execute(sql,params![inv[k].s(),id,inv["role"].n()])?;}
 }
    Ok(())
}
pub fn accept(s: &Scope, m: &J) -> Result<J> {
    let u = &s.u;
    need(!u.public())?;
    let inv = invitation(s.site, s.db, &m["invite"])?;
    ensure(
        inv["creator"] != u.id,
        409,
        "这是你生成的邀请。请用其他账号或无痕窗口打开。",
    )?;
    let upgrade = !u.member() && inv["kind"] == "member";
    ensure(
        upgrade || inv["team"].yes() || inv["pid"].yes(),
        409,
        "此账号已经是工作区成员",
    )?;
    if upgrade {
        s.db.execute("UPDATE users SET kind='member' WHERE id=?", [&u.id])?;
    }
    apply_invite(s.db, &inv, &u.id)?;
    audit(
        s.db,
        &u.id,
        "accept",
        if inv["pid"].yes() {
            inv["pid"].s()
        } else {
            inv["team"].s()
        },
    )?;
    bump(s.db)?;
    Ok(json!({"page":inv["pid"]}))
}
/// Add or update an authenticated site user in the target workspace via a valid invite.
///
/// Caller must pass server-verified identity fields (`uid`, `username`, `display`) and run inside
/// a write transaction (`BEGIN IMMEDIATE`). Identity matches strictly by `users.id = uid`,
/// never by `username`. No password or credential fields are copied.
pub fn accept_site_user(
    site: &Site,
    db: &Db,
    uid: &str,
    username: &str,
    display: &str,
    invite: &str,
) -> Result<J> {
    ensure(ident(uid), 422, "账号标识无效")?;
    let login = self::username(&J::from(username))?;
    let display_val = J::from(display);
    let name = if display.is_empty() {
        &login[..login.len().min(36)]
    } else {
        text(&display_val, 36, false)?.trim()
    };
    ensure(
        !name.contains(['\n', '\r', '@']),
        400,
        "显示名称不可包含 @ 或换行",
    )?;

    let inv = invitation(site, db, &J::from(invite))?;
    let inv_kind = inv["kind"].s();
    let pid = inv["pid"].s();
    let team = inv["team"].s();
    need(matches!(inv_kind, "guest" | "member"))?;
    need(inv_kind == "member" || (!pid.is_empty() && team.is_empty()))?;

    let existing = one(
        db,
        "SELECT id,username,name,kind,disabled FROM users WHERE id=?",
        [uid],
    )?;
    let (created, upgraded, final_kind) = if let Some(row) = existing {
        let cur_kind = row["kind"].s();
        need(cur_kind != "anonymous")?;
        ensure(!row["disabled"].yes(), 403, "此账号在该工作空间已停用")?;
        ensure(
            inv["creator"] != uid,
            409,
            "这是你生成的邀请。请用其他账号或无痕窗口打开。",
        )?;
        let upgraded = !member(cur_kind) && inv_kind == "member";
        ensure(
            upgraded || !team.is_empty() || !pid.is_empty(),
            409,
            "此账号已经是工作区成员",
        )?;
        let final_kind = if upgraded { "member" } else { cur_kind }.to_string();
        if upgraded {
            db.execute("UPDATE users SET kind='member' WHERE id=?", [uid])?;
        }
        (false, upgraded, final_kind)
    } else {
        ensure(
            inv["creator"] != uid,
            409,
            "这是你生成的邀请。请用其他账号或无痕窗口打开。",
        )?;
        ensure(
            !found(db, "SELECT 1 FROM users WHERE username=?", [&login])?,
            409,
            "此工作空间已存在同名账号",
        )?;
        db.execute(
            "INSERT INTO users(id,username,name,kind,salt,verifier,scheme,disabled,created) VALUES(?,?,?,?,NULL,NULL,NULL,0,?)",
            params![uid, login, name, inv_kind, now()],
        )
        .map_err(|e| {
            if matches!(
                e.sqlite_error_code(),
                Some(rusqlite::ErrorCode::ConstraintViolation)
            ) {
                err(409, "此工作空间已存在同名账号")
            } else {
                Problem::from(e)
            }
        })?;
        (true, false, inv_kind.to_string())
    };

    apply_invite(db, &inv, uid)?;
    audit(db, uid, "accept", if !pid.is_empty() { pid } else { team })?;
    bump(db)?;
    let role = if !pid.is_empty() || !team.is_empty() {
        inv["role"].n()
    } else {
        0
    };
    Ok(json!({
        "uid": uid,
        "kind": final_kind,
        "created": created,
        "upgraded": upgraded,
        "page": pid,
        "team": team,
        "role": role,
    }))
}
pub fn invite(s: &Scope, m: &J) -> Result<J> {
    let u = &s.u;
    let pid = m["page"].s();
    let team = m["team"].s();
    let kind = opt(m, "kind", "guest");
    need(matches!(kind, "guest" | "member") && (pid.is_empty() || s.role(pid) == FULL))?;
    if !team.is_empty() {
        need(manage_space(s.db, u, team)? && kind == "member" && u.admin())?;
    }
    need(if kind == "member" {
        u.admin()
    } else {
        !pid.is_empty() && team.is_empty()
    })?;
    let role = level(m.get("role").unwrap_or(&J::from(COMMENT)), EDIT)?;
    let minutes = m.get("minutes").map_or(1440, J::n);
    need(role >= 1 && (1..=43200).contains(&minutes))?;
    let code = token(32);
    let stamp = now();
    s.db.execute(
        "INSERT INTO invites VALUES(?,?,?,?,?,?,?,?)",
        params![
            digest(&code),
            u.id,
            pid,
            kind,
            role,
            stamp + minutes * 60000,
            stamp,
            team
        ],
    )?;
    audit(s.db, &u.id, "invite", pid)?;
    Ok(json!({"code":code}))
}

pub type Credentials = (Vec<u8>, Vec<u8>, String);
fn hash(pw: &str, salt: &[u8], scheme: &str) -> Result<Vec<u8>> {
    let mut buf = vec![0; 32];
    match scheme {
        "scrypt-17" => scrypt::scrypt(
            pw.as_bytes(),
            salt,
            &scrypt::Params::new(17, 8, 1, 32).map_err(|_| internal())?,
            &mut buf,
        )
        .map_err(|_| internal())?,
        "pbkdf2-sha256-600000" => {
            pbkdf2::pbkdf2_hmac::<Sha256>(pw.as_bytes(), salt, 600000, &mut buf)
        }
        _ => return Err(internal()),
    };
    Ok(buf)
}
pub(crate) fn credentials(v: &J) -> Result<Credentials> {
    let pw = text(v, 256, false)?;
    ensure(pw.trim().chars().count() >= 12, 422, "密码至少 12 个字符")?;
    let mut salt = vec![0; 32];
    OsRng.fill_bytes(&mut salt);
    let scheme = "scrypt-17";
    let verifier = hash(pw, &salt, scheme)?;
    Ok((salt, verifier, scheme.to_string()))
}
fn creds(db: &Db, id: &str) -> Result<Option<Credentials>> {
    Ok(db.query_row("SELECT salt,verifier,scheme FROM users WHERE id=? AND verifier IS NOT NULL AND disabled=0 AND kind!='anonymous'",[id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?)
}
fn verify(db: &Db, id: &str, v: &J) -> Result<Credentials> {
    verify_key(creds(db, id)?, v)
}
pub(crate) fn verify_key(key: Option<Credentials>, v: &J) -> Result<Credentials> {
    let pw = text(v, 256, true)?;
    let dummy = (vec![0; 32], vec![0; 32], "scrypt-17".to_string());
    let (salt, expected, scheme) = key.as_ref().unwrap_or(&dummy);
    let actual = hash(pw, salt, scheme)?;
    ensure(
        bool::from(actual.ct_eq(expected)) && key.is_some(),
        401,
        "账号或密码不正确",
    )?;
    key.ok_or_else(denied)
}
pub fn authenticate(
    cfg: &Config,
    reg: &Registry,
    site: &Site,
    r: &Route,
    h: &HeaderMap,
    m: &J,
) -> Result<Response> {
    need(r.link.is_empty() && !h.contains_key("authorization"))?;
    let cmd = m["action"].s();
    let mut db = site.db()?;
    let session = match cmd {
        "login" => {
            let name = username(&m["username"])?;
            let id = maybe::<String>(
                &db,
                "SELECT id FROM users WHERE username=? AND kind!='anonymous'",
                [&name],
            )?
            .unwrap_or_default();
            if id.is_empty() || creds(&db, &id)?.is_none() {
                if let Some(res) = crate::site_accounts::login(cfg, reg, r, h, m, &name)? {
                    return Ok(res);
                }
            }
            let c = verify(&db, &id, &m["password"])?;
            tx(&mut db, true, |d| {
                need(creds(d, &id)?.as_ref() == Some(&c))?;
                crate::site_identity::enabled(&*reg.primary.db()?, &id)?;
                issue(d, &id, h, m["remember"].yes(), "")
            })?
        }
        "password" => {
            let u = who(cfg, reg, r, h, &db)?;
            need(!u.public() && !u.sid.starts_with("api:"))?;
            if let Some(res) = crate::site_accounts::password(cfg, reg, h, m, &u)? {
                return Ok(res);
            }
            let prior = verify(&db, &u.id, &m["old"])?;
            let c = credentials(&m["password"])?;
            tx(&mut db, true, |d| {
                need(
                    who(cfg, reg, r, h, d)?.id == u.id && creds(d, &u.id)?.as_ref() == Some(&prior),
                )?;
                d.execute(
                    "UPDATE users SET salt=?,verifier=?,scheme=? WHERE id=?",
                    params![c.0, c.1, c.2, u.id],
                )?;
                d.execute("DELETE FROM sessions WHERE user=?", [&u.id])?;
                crate::workspaces::sync_account(reg, site, d, &u, "password", Some(&c))?;
                issue(d, &u.id, h, false, "")
            })?
        }
        "claim" | "setup" | "join" => {
            if cmd != "join" {
                ensure(!cfg.secure, 403, "请从本机进行初始化")?;
            }
            let login = username(&m["username"])?;
            let display = if m["name"].yes() {
                text(&m["name"], 36, false)?.trim()
            } else {
                login.as_str()
            };
            ensure(
                !display.contains(['\n', '\r', '@']),
                400,
                "显示名称不可包含 @ 或换行",
            )?;
            if cmd == "claim" {
                let id = meta(&db, "claim")?;
                ensure(
                    found(
                        &db,
                        "SELECT 1 FROM users WHERE id=? AND kind='owner'",
                        [&id],
                    )?,
                    409,
                    "此账号已完成认领",
                )?;
                let c = if creds(&db, &id)?.is_some() {
                    verify(&db, &id, &m["password"])?
                } else {
                    credentials(&m["password"])?
                };
                tx(&mut db, true, |d| {
                    ensure(
                        d.execute("DELETE FROM meta WHERE k='claim' AND v=?", [&id])? == 1,
                        409,
                        "此账号已完成认领",
                    )?;
                    d.execute(
                        "UPDATE users SET username=?,name=?,salt=?,verifier=?,scheme=? WHERE id=?",
                        params![login, display, c.0, c.1, c.2, id],
                    )?;
                    issue(d, &id, h, false, "")
                })?
            } else {
                let c = credentials(&m["password"])?;
                tx(&mut db, true, |d| {
                    let inv = if cmd == "setup" {
                        ensure(eligible(d)?, 409, "已完成初始化")?;
                        None
                    } else {
                        if r.primary() {
                            crate::site_identity::allow_join(d, &login)?;
                        } else {
                            crate::site_identity::allow_join(&*reg.primary.db()?, &login)?;
                        }
                        Some(invitation(site, d, &m["invite"])?)
                    };
                    let kind = inv.as_ref().map_or("owner", |v| v["kind"].s());
                    let id = uid();
                    ensure(
                        !found(d, "SELECT 1 FROM users WHERE username=?", [&login])?,
                        409,
                        "账号已经存在",
                    )?;
                    d.execute("INSERT INTO users(id,username,name,kind,salt,verifier,scheme,created) VALUES(?,?,?,?,?,?,?,?)",params![id,login,display,kind,c.0,c.1,c.2,now()])?;
                    if let Some(i) = &inv {
                        apply_invite(d, i, &id)?;
                        if !r.ws.is_empty() {
                            tx(&mut *reg.primary.db()?, true, |p| {
                                crate::site_identity::allow_join(p, &login)?;
                                crate::site_accounts::index(p, &id, &r.ws)
                            })?;
                        }
                    }
                    bump(d)?;
                    if member(kind) {
                        crate::store::seed(d, &id)?;
                    }
                    issue(d, &id, h, false, "")
                })?
            }
        }
        _ => return Err(invalid()),
    };
    let mut response = Json(json!({"ok":true})).into_response();
    set_session(&mut response, cfg, r, session)?;
    Ok(response)
}
