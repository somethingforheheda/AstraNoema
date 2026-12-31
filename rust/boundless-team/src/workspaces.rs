//! Registry metadata lives in the primary database. Each workspace has its
//! own sessions, page ACLs, attachments and encrypted credentials.
use crate::{
    agent_bridge::Runs,
    auth::{actor_by_id, Actor, Credentials},
    common::*,
    scope::Scope,
    site::*,
};
// A display alias for the original primary workspace only. Keep the
// stored name intact, including same-named user-created workspaces.
pub fn display_name(db: &Db, id: &str) -> Result<String> {
    let name = meta(db, "name")?;
    if name.is_empty()
        || id.is_empty() && matches!(name.as_str(), "墨页" | "无界笔记" | "星念 · AstraNoema")
    {
        Ok("星念笔记 · AstraNoema".into())
    } else {
        Ok(name)
    }
}

pub fn info(db: &Db, id: &str) -> Result<J> {
    let count: i64 = scalar(
        db,
        "SELECT count(*) FROM users WHERE disabled=0 AND kind!='anonymous'",
        [],
    )?;
    let name = display_name(db, id)?;
    Ok(
        json!({"id":id,"name":name,"icon":meta(db,"icon")?,"isPrimary":id.is_empty(),"members":count,"url":if id.is_empty(){"/".to_string()}else{format!("/w/{id}/")}}),
    )
}
// A pre-registry release may have admitted a workspace-local member during
// rollback. Recover their original space by immutable ID. Avoid constructing
// Sites or opening vaults for unrelated accounts.
fn local_origin(reg: &Registry, db: &Db, user: &str, current: &str) -> Result<Option<String>> {
    if current.is_empty()
        || !found(
            db,
            "SELECT 1 FROM workspaces WHERE id=?2 AND owner=?1
         AND NOT EXISTS (SELECT 1 FROM users WHERE id=?1)
         AND NOT EXISTS (SELECT 1 FROM site_accounts WHERE user_id=?1)
         AND NOT EXISTS (SELECT 1 FROM site_memberships m JOIN workspaces w ON w.id=m.workspace
                         WHERE m.user_id=?1 AND w.owner<>?1)",
            params![user, current],
        )?
    {
        return Ok(None);
    }
    let base = reg.primary.root.join("workspaces");
    need(!base.is_symlink())?;
    let mut st = db.prepare_cached(
        "SELECT id FROM workspaces WHERE owner<>?
         AND id NOT IN (SELECT workspace FROM site_legacy_workspaces) ORDER BY created,id",
    )?;
    for row in st.query_map([user], |r| r.get::<_, String>(0))? {
        let wid = row?;
        let folder = base.join(&wid);
        if !ident(&wid) || folder.is_symlink() {
            continue;
        }
        let path = folder.join("team.sqlite3");
        if !path.is_file() || path.is_symlink() {
            continue;
        }
        let Ok(probe) = Db::open_with_flags(
            path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        ) else {
            continue;
        };
        probe.busy_timeout(Duration::from_millis(250))?;
        probe.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")?;
        if matches!(
            found(
                &probe,
                "SELECT 1 FROM users WHERE id=? AND disabled=0 AND kind!='anonymous'",
                [user]
            ),
            Ok(true)
        ) {
            return Ok(Some(wid));
        }
    }
    Ok(None)
}

fn ids(reg: &Registry, user: &str, current: &str) -> Result<Vec<String>> {
    let p = reg.primary.db()?;
    // Owned workspaces already include current in the fallback case.
    let origin = local_origin(reg, &p, user, current)?;
    let current = origin.as_deref().unwrap_or(current);
    let mut st = p.prepare_cached(
        "SELECT id,name,icon FROM workspaces WHERE id IN (
        SELECT workspace FROM site_memberships WHERE user_id=?1
        UNION SELECT id FROM workspaces WHERE owner=?1
        UNION SELECT workspace FROM site_legacy_workspaces
            WHERE NOT EXISTS (SELECT 1 FROM site_accounts WHERE user_id=?1)
        UNION SELECT ?2) ORDER BY created,id",
    )?;
    let mut ids = vec![String::new()];
    for k in st.query_map(params![user, current], |r| r.get(0))? {
        ids.push(k?);
    }
    Ok(ids)
}
pub fn list(reg: &Registry, s: &Scope) -> Result<J> {
    let mut items = vec![];
    for w in ids(reg, &s.u.id, &s.site.id)? {
        let db;
        let c = if w == s.site.id {
            s.db
        } else {
            let site = match reg.resolve(&w) {
                Err(Problem(404, _)) => continue,
                other => other?,
            };
            db = match site.db() {
                Err(Problem(404, _)) => continue,
                other => other?,
            };
            &db
        };
        if let Some(actor) = actor_by_id(c, &s.u.id)? {
            let mut item = info(c, &w)?;
            item["kind"] = actor["kind"].clone();
            item["current"] = J::from(w == s.site.id);
            items.push(item);
        }
    }
    Ok(J::Array(items))
}
pub(crate) fn portable_preferences(db: &Db, id: &str) -> Result<J> {
    let mut portable = prefs(db, id)?;
    portable.map_mut()?.retain(|k, _| matches!(k.as_str(), "portrait" | "notify"));
    Ok(portable)
}
pub(crate) fn photo(db: &Db, id: &str) -> Result<Option<(String, Vec<u8>)>> {
    Ok(db
        .query_row(
            "SELECT version,png FROM portrait_images WHERE user=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?)
}
fn copy_photo(from: &Db, to: &Db, id: &str, other: &str) -> Result<()> {
    if let Some((version, png)) = photo(from, id)? {
        to.execute(
            "INSERT OR REPLACE INTO portrait_images VALUES(?,?,?)",
            params![other, version, png],
        )?;
    } else {
        to.execute("DELETE FROM portrait_images WHERE user=?", [other])?;
    }
    Ok(())
}
pub fn sync_account(
    reg: &Registry,
    site: &Site,
    db: &Db,
    u: &Actor,
    kind: &str,
    creds: Option<&Credentials>,
) -> Result<()> {
    need(!u.public())?;
    let source = prefs(db, &u.id)?;
    let name = scalar::<String>(db, "SELECT name FROM users WHERE id=?", [&u.id])?;
    if kind == "profile" {
        let sync = |d: &Db| -> Result<()> {
            d.execute(
                "UPDATE site_accounts SET name=? WHERE user_id=?",
                params![name, u.id],
            )?;
            d.execute("UPDATE site_local_accounts SET name=? WHERE user_id=?", params![name, u.id])?;
            Ok(())
        };
        if site.id.is_empty() {
            sync(db)?;
        } else {
            sync(&*reg.primary.db()?)?;
        }
    }
    for wid in ids(reg, &u.id, &site.id)? {
        if wid == site.id {
            continue;
        }
        let mut other = reg.resolve(&wid)?.db()?;
        tx(&mut other, true, |d| {
            let Some(row) = actor_by_id(d, &u.id)? else {
                return Ok(());
            };
            let id = row["id"].s();
            match kind {
                "profile" => {
                    d.execute("UPDATE users SET name=? WHERE id=?", params![name, id])?;
                    bump(d)?;
                }
                "password" => {
                    let c = creds.ok_or_else(invalid)?;
                    d.execute(
                        "UPDATE users SET salt=?,verifier=?,scheme=? WHERE id=? AND verifier IS NOT NULL",
                        params![c.0, c.1, c.2, id],
                    )?;
                    d.execute("DELETE FROM sessions WHERE user=?", [id])?;
                }
                "portrait-save" | "notify-prefs" => {
                    let mut target = prefs(d, id)?;
                    if kind == "portrait-save" {
                        if source["portrait"].yes() {
                            target["portrait"] = source["portrait"].clone();
                        } else {
                            target.drop_key("portrait");
                        }
                        copy_photo(db, d, &u.id, id)?;
                    } else {
                        target["notify"] = source["notify"].clone();
                    }
                    set_prefs(d, id, &target)?;
                }
                _ => return Err(invalid()),
            }
            Ok(())
        })?;
    }
    Ok(())
}
fn in_primary<T>(reg: &Registry, s: &Scope, f: impl FnOnce(&Db) -> Result<T>) -> Result<T> {
    if s.site.id.is_empty() {
        f(s.db)
    } else {
        tx(&mut *reg.primary.db()?, true, f)
    }
}
fn bump_registry_access(p: &Db) -> Result<()> {
    let before: i64 = scalar(
        p,
        "SELECT CAST(v AS INTEGER) FROM meta WHERE k='access'",
        [],
    )?;
    let start = registry_access_floor(p, before)?;
    bump(p)?;
    p.execute(
        "INSERT OR REPLACE INTO meta(k,v) VALUES('registry_access_span',?)",
        [format!("{}:{}", start, before + 1)],
    )?;
    Ok(())
}
pub fn sync_name(reg: &Registry, s: &Scope, name: &str) -> Result<()> {
    if !s.site.id.is_empty() {
        in_primary(reg, s, |db| {
            if db.execute(
                "UPDATE workspaces SET name=? WHERE id=?",
                params![name, s.site.id],
            )? == 1
            {
                bump_registry_access(db)?;
            }
            Ok(())
        })?;
    }
    Ok(())
}
/// Reserve a brand new directory without following a symlink or sharing a
/// partial workspace. Until publication succeeds, any error drops just this path.
pub(super) struct PendingHome {
    pub id: String,
    path: PathBuf,
    finished: bool,
}
impl Drop for PendingHome {
    fn drop(&mut self) {
        if !self.finished {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }
}
impl PendingHome {
    pub fn new(primary: &Site) -> Result<Self> {
        use std::os::unix::fs::DirBuilderExt;
        let id = hex::encode(rand::random::<[u8; 6]>());
        let base = primary.root.join("workspaces");
        mkdir(&base)?;
        let path = base.join(&id);
        std::fs::DirBuilder::new().mode(0o700).create(&path)?;
        Ok(Self {
            id,
            path,
            finished: false,
        })
    }
    pub fn initialize(
        &self,
        owner: impl FnOnce(&Db) -> Result<()>,
        id: &str,
        name: &str,
        icon: &str,
    ) -> Result<()> {
        let child = Site::open(self.path.clone(), self.id.clone(), true)?;
        let mut db = child.db()?;
        tx(&mut db, true, |d| {
            owner(d)?;
            d.execute("INSERT OR REPLACE INTO meta VALUES('name',?),('icon',?),('automation_secondary_ready',?)",params![name,icon,now().to_string()])?;
            crate::store::seed(d, id)
        })
    }
    pub fn publish(&self, db: &Db, id: &str, name: &str, icon: &str) -> Result<()> {
        allow_next(db, id)?;
        db.execute(
            "INSERT INTO workspaces(id,name,icon,owner,created) VALUES(?,?,?,?,?)",
            params![self.id, name, icon, id, now()],
        )?;
        crate::site_accounts::index(db, id, &self.id)?;
        audit(db, id, "workspace-create", &self.id)
    }
    pub fn finish(mut self) -> String {
        self.finished = true;
        format!("/w/{}/", self.id)
    }
}

fn allow_next(db: &Db, owner: &str) -> Result<()> {
    crate::site_identity::enabled(db, owner)?;
    let (cap, used): (i64, i64) = db.query_row(
        "SELECT COALESCE((SELECT workspace_limit FROM site_quotas WHERE user_id=?1),
          (SELECT workspace_limit FROM site_settings WHERE id=1 AND EXISTS
            (SELECT 1 FROM site_accounts WHERE user_id=?1 UNION ALL
             SELECT 1 FROM site_local_accounts WHERE user_id=?1)),0),
        (SELECT COUNT(*) FROM workspaces WHERE owner=?1) +
        EXISTS(SELECT 1 FROM users WHERE id=?1 AND rowid=
            (SELECT rowid FROM users WHERE kind='owner' ORDER BY rowid LIMIT 1))",
        [owner],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    ensure(cap == 0 || used < cap, 422, "已达到个人工作空间数量上限")
}

fn retire(db: &Db, id: &str, wid: &str) -> Result<()> {
    if found(
        db,
        "SELECT 1 FROM site_accounts WHERE user_id=? AND home_workspace=?",
        params![id, wid],
    )? {
        let next = maybe::<String>(
            db,
            "SELECT id FROM workspaces WHERE owner=? AND id!=? ORDER BY created,id LIMIT 1",
            params![id, wid],
        )?
        .ok_or_else(|| err(409, "请至少保留一个自己的个人工作空间"))?;
        db.execute(
            "UPDATE site_accounts SET home_workspace=? WHERE user_id=?",
            params![next, id],
        )?;
    }
    db.execute("DELETE FROM site_memberships WHERE workspace=?", [wid])?;
    db.execute(
        "DELETE FROM site_legacy_workspaces WHERE workspace=?",
        [wid],
    )?;
    Ok(())
}

pub fn create(reg: &Registry, s: &Scope, m: &J) -> Result<J> {
    ensure(s.u.member(), 403, "仅工作区成员可以新建工作空间")?;
    let name = text(&m["name"], 65, false)?.trim();
    ensure(!name.contains(['\r', '\n']), 422, "工作空间名称格式无效")?;
    let icon = if m["icon"].yes() {
        text(&m["icon"], 16, true)?.trim()
    } else {
        ""
    };
    let u = &s.u;
    allow_next(&*reg.primary.db()?, &u.id)?;
    let (user,salt,ver,scheme)=s.db.query_row(
        "SELECT username,salt,verifier,scheme FROM users WHERE id=? AND disabled=0 AND kind!='anonymous'",
        [&u.id], |r| Ok((r.get::<_,String>(0)?,r.get::<_,Option<Vec<u8>>>(1)?,
          r.get::<_,Option<Vec<u8>>>(2)?,r.get::<_,Option<String>>(3)?)))?;
    let portable = portable_preferences(s.db, &u.id)?;
    let home = PendingHome::new(&reg.primary)?;
    home.initialize(|db|{
        db.execute("INSERT INTO users(id,username,name,kind,salt,verifier,scheme,disabled,prefs,created) VALUES(?,?,?,'owner',?,?,?,0,?,?)",params![u.id,user,u.name,salt,ver,scheme,dump(&portable),now()])?;
        copy_photo(s.db,db,&u.id,&u.id)
    },&u.id,name,icon)?;
    // The decisive count and insert are in a single registry write transaction.
    in_primary(reg, s, |db| home.publish(db, &u.id, name, icon))?;
    let wid = home.id.clone();
    let url = home.finish();
    Ok(json!({"id":wid,"name":name,"icon":icon,"url":url}))
}
pub fn update(reg: &Registry, s: &Scope, m: &J) -> Result<J> {
    ensure(s.u.admin(), 403, "仅管理员可修改工作空间设置")?;
    let name = if m["name"].is_null() {
        meta(s.db, "name")?
    } else {
        text(&m["name"], 65, false)?.trim().into()
    };
    ensure(!name.contains(['\r', '\n']), 422, "工作空间名称格式无效")?;
    let icon = if m["icon"].is_null() {
        meta(s.db, "icon")?
    } else {
        text(&m["icon"], 16, true)?.trim().into()
    };
    s.db.execute(
        "INSERT OR REPLACE INTO meta VALUES('name',?),('icon',?)",
        params![name, icon],
    )?;
    bump(s.db)?;
    let wid = &s.site.id;
    audit(
        s.db,
        &s.u.id,
        "workspace-update",
        if wid.is_empty() { "default" } else { wid },
    )?;
    if !wid.is_empty() {
        in_primary(reg, s, |db| {
            if db.execute(
                "UPDATE workspaces SET name=?,icon=? WHERE id=?",
                params![name, icon, wid],
            )? == 1
            {
                bump_registry_access(db)?;
            }
            Ok(())
        })?;
    }
    Ok(json!({"id":wid,"name":name,"icon":icon}))
}
pub fn remove(reg: &Registry, runs: &Runs, s: &Scope, m: &J) -> Result<J> {
    let wid = &s.site.id;
    ensure(!wid.is_empty(), 400, "默认工作空间不可删除")?;
    ensure(s.u.kind == "owner", 403, "仅工作空间所有者可删除工作空间")?;
    ensure(
        m["confirm"].is_string() && m["confirm"].s().trim() == meta(s.db, "name")?.trim(),
        422,
        "输入的工作空间名称不匹配",
    )?;
    let root = reg.primary.root.join("workspaces");
    let path = root.join(wid);
    need(!root.is_symlink() && !path.is_symlink() && path == s.site.root && ident(wid))?;
    in_primary(reg, s, |p| {
        retire(p, &s.u.id, wid)?;
        need(
            p.execute(
                "DELETE FROM workspaces WHERE id=? AND owner=?",
                params![wid, s.u.id],
            )? == 1,
        )?;
        p.execute(
            "DELETE FROM site_local_accounts WHERE NOT EXISTS
             (SELECT 1 FROM site_memberships m WHERE m.user_id=site_local_accounts.user_id)
             AND NOT EXISTS (SELECT 1 FROM workspaces w WHERE w.owner=site_local_accounts.user_id)",
            [],
        )?;
        bump_registry_access(p)?;
        // Refresh the workspace picker without invalidating an independent
        // primary chat. Record exactly this non-ACL bump in the same transaction.
        p.execute(
            "INSERT INTO meta(k,v) VALUES('registry_removals','1') ON CONFLICT(k) DO UPDATE SET v=CAST(v AS INTEGER)+1",
            [],
        )?;
        audit(p, &s.u.id, "workspace-delete", wid)
    })?;
    reg.remove(wid)?;
    runs.revoke_workspace(wid);
    // Drop only a registered, explicitly confirmed child. The main workspace
    // and an unrelated path can never enter this branch.
    std::fs::remove_dir_all(path)?;
    Ok(json!({"ok":true,"redirect":"/"}))
}
