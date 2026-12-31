//! Existing ACL contracts: explicit users, spaces, inherited access and
//! anonymous links. Preview always uses the real projection.
use crate::{
    admin::membership,
    auth::{account, sharing_target},
    common::*,
    projection::{assets, project_db, project_page},
    scope::Scope,
};
fn describe(s: &Scope, pid: &str) -> Result<J> {
    let mut why = vec![];
    let row = s.cat.pages.get(pid).ok_or_else(denied)?;
    if row.owner == s.u.id && s.u.member() {
        why.push(json!(["页面所有者", FULL]));
    }
    if row.inherit && s.role(&row.parent) > 0 {
        why.push(json!(["继承父页面", s.role(&row.parent)]));
    }
    if row.parent.is_empty() {
        if let Some(role) = s.spaces.get(&row.space) {
            why.push(json!(["所属团队空间", role]));
        }
    }
    for r in all(s.db, "SELECT subject,role FROM acl WHERE pid=?", [pid])? {
        let target = r["subject"].s();
        if target == s.u.id {
            why.push(json!(["直接授权", r["role"]]));
        }
        if target == "members" && s.u.member() {
            why.push(json!(["工作区全体成员", r["role"]]));
        }
        if s.spaces.contains_key(target) {
            why.push(json!(["群组或团队授权", r["role"]]));
        }
    }
    if !row.dbid.is_empty() && s.role(pid) > 0 && s.assigned(pid) {
        if let Some(rule) = s.cat.rules.get(&row.dbid) {
            why.push(json!(["记录分配", rule["assigned"]]));
        }
    }
    Ok(J::Array(why))
}
fn preview(s: &Scope, pid: &str, target: &str, proposed_role: Option<&J>) -> Result<J> {
    let u = sharing_target(s.db, target)?;
    let view = s.for_user(u)?;
    let role = view.role(pid);
    need(
        !view.u.public()
            && (view.u.member() || role > 0
                || found(s.db, "SELECT 1 FROM requests WHERE pid=? AND user=?", [pid, target])?
                || found(
                    s.db,
                    "SELECT 1 FROM acl WHERE pid=? AND subject=?",
                    [pid, target],
                )?),
    )?;
    let mut out = json!({"role":role,"name":view.u.name,"why":if role>0{describe(&view,pid)?}else{json!([])},"tables":[],"childCount":0});
    if let Some(value) = proposed_role {
        // A fresh resolver keeps the current role cache and stored ACL intact.
        // Only return the hypothetical level, never its projected data.
        let mut next = level(value, if view.u.member() { FULL } else { EDIT })?;
        let mut proposed = s.for_user(view.u.clone())?;
        for row in all(
            s.db,
            "SELECT subject,role FROM acl WHERE pid=? AND subject<>?",
            [pid, target],
        )? {
            let key = row["subject"].s();
            if proposed.spaces.contains_key(key) || key == "members" && proposed.u.member() {
                next = next.max(row["role"].n());
            }
        }
        proposed.grants.remove(pid);
        if next > 0 {
            proposed.grants.insert(pid.to_owned(), next);
        }
        out["afterRole"] = proposed.role(pid).into();
        out["access"] = s.cat.epoch.into();
        return Ok(out);
    }
    if role == 0 {
        return Ok(out);
    }
    let page = project_page(&view, raw(s.db, "pages", pid)?)?;
    out["childCount"] = page["blocks"]
        .items()
        .iter()
        .filter(|b| b["type"] == "page" && s.role(b["page"].s()) > 0)
        .count()
        .into();
    for b in page["blocks"].items() {
        let did = b["db"].s();
        if b["type"] != "database" || s.db_role(did) != FULL {
            continue;
        }
        let d = project_db(&view, raw(s.db, "dbs", did)?)?;
        let rows = map_strings(&d["order"])
            .filter(|i| s.role(i) > 0 && !view.hidden(i))
            .collect::<Vec<_>>();
        let source = &s.cat.dbs[did].page;
        let locked = raw(s.db, "pages", source)?["locked"].yes();
        let add = !locked
            && (!d["locked"].yes() || view.db_role(did) == FULL)
            && view.db_role(did) >= CONTENT;
        let mut edit = false;
        if !locked {
            for id in &rows {
                if view.can_write(id) && !raw(s.db, "pages", id)?["locked"].yes() {
                    edit = true;
                    break;
                }
            }
        }
        let cols = d["columns"]
            .items()
            .iter()
            .map(|c| json!({"name":c["name"],"edit":(edit || add) && view.column(did,c["id"].s())>=CONTENT && !matches!(c["type"].s(),"formula"|"rollup"|"created"|"updated"|"id")}))
            .collect::<Vec<_>>();
        let mut samples = vec![];
        for i in rows.iter().take(4) {
            samples.push(raw(s.db, "pages", i)?["title"].clone());
        }
        out["tables"]
            .list_mut()?
            .push(json!({"title":d["title"],"source":did,"role":view.db_role(did),"linked":b["linked"].yes(),"add":add,"edit":edit,"rows":rows.len(),"columns":cols,"samples":samples}));
    }
    Ok(out)
}
fn move_preview(s: &Scope, pid: &str, dest: &str) -> Result<J> {
    let row = &s.cat.pages[pid];
    need(
        row.owner == s.u.id
            && row.parent.is_empty()
            && (dest.is_empty() || s.spaces.get(dest).is_some_and(|v| *v >= EDIT)),
    )?;
    let before = membership(s.db, &row.space)?;
    let after = membership(s.db, dest)?;
    let mut changes = vec![];
    for id in before
        .entries()
        .keys()
        .chain(after.entries().keys())
        .collect::<std::collections::BTreeSet<_>>()
    {
        if id == &s.u.id
            || !found(
                s.db,
                "SELECT 1 FROM users WHERE id=? AND disabled=0 AND kind!='guest'",
                [id],
            )?
        {
            continue;
        }
        let t = s.for_user(account(s.db, id)?)?;
        let old = t.role(pid);
        let role = after[id].n().max(t.grants.get(pid).copied().unwrap_or(0));
        if old != role {
            changes.push(json!({"name":t.u.name,"old":old,"role":role}));
        }
    }
    Ok(json!({"changes":changes,"access":s.cat.epoch}))
}
fn public_preview(s: &Scope, pid: &str, m: &J, general: bool) -> Result<J> {
    need(s.cat.pages[pid].owner == s.u.id && !s.hidden(pid))?;
    let role = level(&m["role"], EDIT)?;
    need(matches!(role, VIEW | COMMENT | EDIT))?;
    let link = json!({"pid":pid,"role":role,"children":m["children"].yes(),"records":m["records"].yes(),"uploads":role==EDIT&&m["uploads"].yes()});
    // On save, the command chooses the exact resolver, never a client flag.
    // Keep the existing fingerprint format, with the projected IDs/revisions.
    let mut projection = link.clone();
    projection["general"] = general.into();
    let t = s.preview(projection)?;
    ensure(
        t.role(pid) > 0,
        409,
        "当前记录的权限限制了匿名访问，请核对数据库权限",
    )?;
    let mut pages = 0;
    let mut rows = 0;
    let mut files = HashSet::new();
    let mut dbs = HashSet::new();
    let mut state = vec![];
    let has_files = all(s.db, "SELECT DISTINCT pid FROM refs", [])?
        .into_iter()
        .map(|r| r["pid"].s().to_owned())
        .collect::<HashSet<_>>();
    for (id, p) in t.cat.pages.iter() {
        if t.role(id) == 0 {
            continue;
        }
        state.push(json!([id, t.cat.page_rev(id)]));
        if id != pid {
            if p.dbid.is_empty() {
                pages += 1;
            } else {
                rows += 1;
            }
        }
        if has_files.contains(id) {
            files.extend(
                assets(&project_page(&t, raw(s.db, "pages", id)?)?)
                    .into_iter()
                    .map(str::to_owned),
            );
        }
    }
    for (id, d) in &t.cat.dbs {
        if t.db_role(id) > 0 {
            dbs.insert(id.as_str());
            state.push(json!([id, d.rev]));
        }
    }
    let source = raw(s.db, "pages", pid)?;
    let missing = source["blocks"]
        .items()
        .iter()
        .filter(|b| b["type"] == "database" && !dbs.contains(b["db"].s()))
        .count();
    let fingerprint = digest(dump(&json!([s.cat.epoch, link, state])));
    Ok(
        json!({"children":pages,"records":rows,"files":files.len(),"databases":dbs.len(),"missing":missing,"total":1+pages+rows,"scopeHash":fingerprint}),
    )
}
fn code(s: &Scope, pid: &str, general: bool) -> Result<J> {
    s.site.decrypt(&scalar::<Vec<u8>>(
        s.db,
        if general {
            "SELECT url FROM web_links WHERE pid=?"
        } else {
            "SELECT url FROM links WHERE pid=?"
        },
        [pid],
    )?)
}
pub fn links(s: &Scope) -> Result<J> {
    need(!s.u.public())?;
    let mut items = vec![];
    for row in all(s.db,"SELECT l.general,l.pid,l.role,l.expires,l.children,l.records,l.uploads,p.data AS body,p.owner AS owner,u.name AS ownerName FROM access_links l JOIN pages p ON p.id=l.pid LEFT JOIN users u ON u.id=p.owner WHERE p.trash=0 ORDER BY l.created DESC",[])?{
 let id=row["pid"].s();let general=row["general"].yes();
 if s.hidden(id) || general && row["owner"] != s.u.id {continue;}
 let can=row["owner"]==s.u.id;
 if !can&&s.role(id)!=FULL{continue;}
 let p=parse(row["body"].s())?;
 items.push(json!({"page":id,"title":if p["title"].yes(){p["title"].s()}else{"未命名"},"icon":p["icon"].s(),"general":general,"code":if general {J::from("")} else {code(s,id,false)?},
 "role":row["role"],"expires":row["expires"],"live":row["expires"].n()>now(),"children":row["children"].yes(),"records":row["records"].yes(),"uploads":row["uploads"].yes(),"ownerName":row["ownerName"].s(),"canManage":can}));
 }
    items.sort_by_key(|i| std::cmp::Reverse(i["expires"].n()));
    Ok(json!({"links":items, "access":s.cat.epoch}))
}
// Only the owner's own live routes. Project each route on its own so a
// child, record, ordinary URL and linked view keep their real boundaries.
// Return labels and effective levels only, never another page's code or ID.
fn public_paths(s: &Scope, pid: &str) -> Result<Vec<J>> {
    let mut paths = vec![];
    if s.cat.pages[pid].owner != s.u.id || s.hidden(pid) || s.published.is_empty() {
        return Ok(paths);
    }
    let scope = |children: bool, records: bool, general: bool| {
        s.preview(
            json!({"pid":pid,"role":VIEW,"children":children,"records":records,"general":general}),
        )
    };
    let subtree = scope(true, true, false)?;
    let mut parts = None;
    let mut parents = HashSet::new();
    let mut parent = pid;
    while let Some(row) = s.cat.pages.get(parent).filter(|p| p.inherit) {
        parent = &row.parent;
        if parent.is_empty() || !parents.insert(parent) {
            break;
        }
    }
    let entries = all(s.db, "SELECT pid,role,children,records,general,expires FROM access_links WHERE creator=? AND pid<>? AND expires>? ORDER BY pid,general", params![s.u.id,pid,now()])?;
    for entry in entries {
        let other = entry["pid"].s();
        if !s.published.contains_key(other) || s.hidden(other) {
            continue;
        }
        let up = parents.contains(other);
        if !up && subtree.role(other) == 0 {
            continue;
        }
        let actor = s.preview(entry.clone())?;
        if actor.role(other) == 0 || up && actor.role(pid) == 0 {
            continue;
        }
        let title: String = raw(s.db, "pages", other)?["title"]
            .s()
            .chars()
            .take(80)
            .collect();
        let mut item = json!({"up":up,"title":title,"role":entry["role"],"general":entry["general"].yes(),"expires":entry["expires"]});
        if !up {
            if parts.is_none() {
                parts = Some((
                    scope(true, false, false)?,
                    scope(false, true, false)?,
                    scope(false, true, true)?,
                ));
            }
            if let Some((pages, records, ordinary)) = &parts {
                item["children"] = (records.role(other) == 0).into();
                item["records"] = (pages.role(other) == 0).into();
                item["ordinary"] = (ordinary.role(other) > 0).into();
            }
        }
        paths.push(item);
    }
    Ok(paths)
}

fn settings(s: &Scope, pid: &str) -> Result<J> {
    let row = &s.cat.pages[pid];
    let db = s.db;
    let mut public = J::Null;
    let mut general = J::Null;
    if row.owner == s.u.id {
        if let Some(v) = one(
            db,
            "SELECT role,uploads,children,records,expires FROM links WHERE pid=?",
            [pid],
        )? {
            public = v;
            public["code"] = code(s, pid, false)?;
        }
        general = one(
            db,
            "SELECT role,records,expires FROM web_links WHERE pid=?",
            [pid],
        )?
        .unwrap_or(J::Null);
    }
    let space_name: Option<String> = if row.owner == s.u.id && !row.space.is_empty() {
        scalar(db,"SELECT (SELECT name FROM spaces WHERE id=?)",[&row.space])?
    } else { None };
    let mut grants = json!({});
    for g in all(db,"SELECT a.subject,a.role FROM acl a WHERE a.pid=? AND (a.subject='members' OR EXISTS(SELECT 1 FROM users u WHERE u.id=a.subject AND u.disabled=0 AND u.kind!='anonymous') OR EXISTS(SELECT 1 FROM spaces t WHERE t.id=a.subject))",[pid])?{grants[g["subject"].s()]=g["role"].clone();}
    let requests=all(db,"SELECT r.user FROM requests r JOIN users u ON u.id=r.user WHERE r.pid=? AND u.disabled=0 AND u.kind!='anonymous'",[pid])?.into_iter().map(|v|v["user"].s().to_string()).collect::<Vec<_>>();
    let mut people = vec![];
    let mut edits = vec![];
    for p in all(db,"SELECT id,name,kind,json_extract(prefs,'$.portrait') AS portrait FROM users WHERE disabled=0 AND kind!='anonymous'",[])?{
 let id=p["id"].s();let pending=requests.iter().any(|r|r==id);
 let access=if pending||p["kind"]=="guest"&&grants.get(id).is_none(){s.for_user(account(db,id)?)?.role(pid)}else{0};
 if pending&&access>0{edits.push(id.to_owned());}
 if grants.get(id).is_some()||pending||id==row.owner||p["kind"]!="guest"||access>0{people.push(p);}
 }
    Ok(
        json!({"grants":grants,"why":describe(s,pid)?,"paths":public_paths(s,pid)?,"hasInvites":found(db,"SELECT 1 FROM invites WHERE pid=? AND expires>?",params![pid,now()])?,
 "access":s.cat.epoch,"aiPrivate":s.cat.ai_private.contains(pid),"owner":row.owner,"public":public,"general":general,"inherit":row.inherit,"spaceName":space_name,"space":if row.space.is_empty(){J::Null}else{J::from(row.space.as_str())},"people":people,"requests":requests,"editRequests":edits}),
    )
}
fn publish(s: &Scope, pid: &str, m: &J, general: bool) -> Result<()> {
    let u = &s.u;
    let db = s.db;
    ensure(
        s.cat.pages[pid].owner == u.id,
        403,
        "仅页面所有者可以发布公开链接",
    )?;
    let role = level(&m["role"], if general { VIEW } else { EDIT })?;
    ensure(matches!(role, 0 | 1 | 2 | 4), 403, "请选择有效的公开权限")?;
    if general {
        ensure(
            ["children", "uploads", "rotate"]
                .iter()
                .all(|&k| m.get(k).is_none_or(|v| v == false))
                && m.get("records").is_none_or(J::is_boolean),
            422,
            "通用访问仅支持只读页面和明确选择的记录",
        )?;
        if role == 0 || m.get("access").is_some() {
            ensure(m["access"] == s.cat.epoch, 409, "权限已变化，请重新核对")?;
        }
    }
    if role > 0 {
        let check = public_preview(s, pid, m, general)?;
        ensure(
            (!general && m.get("scopeHash").is_none()) || m["scopeHash"] == check["scopeHash"],
            409,
            "分享范围或内容已经变化，请重新核对",
        )?;
    }
    let table = if general { "web_links" } else { "links" };
    let mut old = one(
        db,
        &format!("SELECT id,expires FROM {table} WHERE pid=?"),
        [pid],
    )?;
    let stamp = now();
    let keep = role > 0 && m["keepExpiry"].yes();
    let prev = old.as_ref().map_or(0, |v| v["expires"].n());
    ensure(!keep || prev > stamp, 409, "链接已过期，请重新设置有效期")?;
    if role == 0 || m["rotate"].yes() || prev <= stamp {
        if let Some(o) = old.take() {
            db.execute("DELETE FROM sessions WHERE share=?", [o["id"].s()])?;
        }
        db.execute(&format!("DELETE FROM {table} WHERE pid=?"), [pid])?;
    }
    if role > 0 {
        need(!s.hidden(pid))?;
        let days = m
            .get("days")
            .map_or(Some(0), J::as_i64)
            .ok_or_else(denied)?;
        need((0..=3650).contains(&days))?;
        let (id, key) = if let Some(o) = old {
            (o["id"].s().to_owned(), code(s, pid, general)?)
        } else {
            (uid(), J::String(token(32)))
        };
        let expiry = if keep {
            prev
        } else if days != 0 {
            stamp + days * DAY
        } else {
            253402300799000
        };
        db.execute(
            &format!("INSERT OR REPLACE INTO {table} VALUES(?,?,?,?,?,?,?,?,?,?,?)"),
            params![
                id,
                digest(key.s()),
                u.id,
                pid,
                role,
                m["children"].yes(),
                m["records"].yes(),
                role >= EDIT && m["uploads"].yes(),
                expiry,
                stamp,
                s.site.seal(&key)?
            ],
        )?;
    }
    Ok(())
}
fn set_rules(s: &Scope, pid: &str, m: &J) -> Result<()> {
    let did = m["db"].s();
    need(s.cat.dbs.get(did).is_some_and(|d| d.page == pid))?;
    let cols = s.columns(did)?;
    let r = &m["rules"];
    need(r.is_object() && r.get("columns").is_none_or(J::is_object))?;
    let field = r["person"].s();
    if r["person"].yes() {
        need(
            field == "@creator"
                || ident(field) && cols.get(field).is_some_and(|c| c["type"] == "person"),
        )?;
    }
    let prev = one(s.db, "SELECT data FROM rules WHERE dbid=?", [did])?
        .map(|row| parse(row["data"].s()))
        .transpose()?;
    let mut clean = json!({"person":if field.is_empty(){J::Null}else{J::from(field)},"onlyAssigned":r["onlyAssigned"].yes(),"assigned":level(r.get("assigned").unwrap_or(&J::from(CONTENT)),EDIT)?,"columns":{}});
    for (k, spec) in r["columns"].entries() {
        need(
            cols.get(k).is_some_and(|c| c["type"] != "title")
                && spec.is_object()
                && spec.get("grants").is_none_or(J::is_object)
                && spec.get("default").is_some(),
        )?;
        let mut grants = json!({});
        for (t, v) in spec["grants"].entries() {
            need(ident(t))?;
            let role = level(v, EDIT)?;
            let unchanged = prev
                .as_ref()
                .and_then(|old| old["columns"][k]["grants"].get(t))
                .is_some_and(|old| old == role);
            if !unchanged {
                need(found(
                    s.db,
                    "SELECT 1 FROM users WHERE id=? AND disabled=0 AND kind!='anonymous' UNION ALL SELECT 1 FROM spaces WHERE id=?",
                    [t, t],
                )?)?;
            }
            grants[t] = role.into();
        }
        let default = level(&spec["default"], EDIT)?;
        if default != EDIT || !grants.entries().is_empty() {
            clean["columns"][k] = json!({"default":default,"grants":grants});
        }
    }
    s.db.execute(
        "INSERT OR REPLACE INTO rules VALUES(?,?)",
        params![did, dump(&clean)],
    )?;
    Ok(())
}

pub fn handle(s: &Scope, cmd: &str, m: &J) -> Result<J> {
    let db = s.db;
    let u = &s.u;
    let pid = m["page"].s();
    let target = m["target"].s();
    need(!u.public() && ident(pid))?;
    if cmd == "request" {
        let role = s.role(pid);
        if m["edit"].yes() {
            need((VIEW..EDIT).contains(&role) && !s.hidden(pid))?;
        } else if !s.cat.pages.contains_key(pid) || !u.member() || role > 0 || s.hidden(pid) {
            return Ok(json!({}));
        }
        if db.execute(
            "INSERT OR IGNORE INTO requests VALUES(?,?,?)",
            params![pid, u.id, now()],
        )? != 0
        {
            crate::social::notify(s, pid, &s.cat.pages[pid].owner, "request", None, "", 0)?;
        }
        return Ok(json!({}));
    }
    if cmd == "my-access" {
        need(s.role(pid) > 0 && !s.hidden(pid))?;
        return Ok(
            json!({"role":s.role(pid),"why":describe(s,pid)?,"pending":found(db,"SELECT 1 FROM requests WHERE pid=? AND user=?",[pid,&u.id])?}),
        );
    }
    need(u.member() && s.role(pid) == FULL)?;
    let row = &s.cat.pages[pid];
    match cmd {
        "sharing" => return settings(s, pid),
        "preview" => return preview(s, pid, target, m.get("proposedRole")),
        "public-preview" => return public_preview(s, pid, m, m["general"] == true),
        "move-preview" => return move_preview(s, pid, m["space"].s()),
        "dismiss-request" => {
            db.execute("DELETE FROM requests WHERE pid=? AND user=?", [pid, target])?;
        }
        "make-private" => {
            need(row.owner == u.id && row.dbid.is_empty() && row.space.is_empty())?;
            ensure(m["access"] == s.cat.epoch, 409, "权限已变化，请重新核对")?;
            for sql in [
                "DELETE FROM acl WHERE pid=?",
                "DELETE FROM invites WHERE pid=?",
                "DELETE FROM requests WHERE pid=?",
                "DELETE FROM sessions WHERE share IN (SELECT id FROM access_links WHERE pid=?)",
                "DELETE FROM web_links WHERE pid=?",
                "DELETE FROM links WHERE pid=?",
            ] {
                db.execute(sql, [pid])?;
            }
            if !row.parent.is_empty() {
                db.execute("UPDATE pages SET inherit=0 WHERE id=?", [pid])?;
            }
        }
        "grant" => {
            if let Some(expected) = m.get("expectedAccess") {
                ensure(*expected == s.cat.epoch, 409, "权限已变化，请重新核对")?;
            }
            ensure(target != row.owner, 422, "无法移除页面所有者")?;
            let role = level(&m["role"], FULL)?;
            if target != "members" && !s.spaces.contains_key(target) {
                let a = sharing_target(db, target)?;
                need(!a.public() && (a.member() || role < FULL))?;
            }
            if role > 0 {
                if m["onlyIfAbsent"] == true {
                    ensure(
                        db.execute(
                            "INSERT OR IGNORE INTO acl VALUES(?,?,?)",
                            params![pid, target, role],
                        )? == 1,
                        409,
                        "该对象已有权限，请刷新后重试",
                    )?;
                } else {
                    db.execute(
                        "INSERT OR REPLACE INTO acl VALUES(?,?,?)",
                        params![pid, target, role],
                    )?;
                }
            } else {
                db.execute("DELETE FROM acl WHERE pid=? AND subject=?", [pid, target])?;
            }
            db.execute("DELETE FROM requests WHERE pid=? AND user=?", [pid, target])?;
            if role > 0 {
                crate::social::notify(s, pid, target, "shared", None, "", 0)?;
            }
        }
        "ai-policy" => {
            need(row.owner == u.id)?;
            db.execute(
                if m["deny"].yes() {
                    "INSERT OR IGNORE INTO ai_private VALUES(?)"
                } else {
                    "DELETE FROM ai_private WHERE pid=?"
                },
                [pid],
            )?;
        }
        "inherit" => {
            need(row.owner == u.id && !row.parent.is_empty() && row.dbid.is_empty())?;
            db.execute(
                "UPDATE pages SET inherit=? WHERE id=?",
                params![m["on"].yes(), pid],
            )?;
        }
        "move-space" => {
            ensure(
                m.get("access").is_none_or(|x| *x == s.cat.epoch),
                409,
                "权限已变化，请重新核对",
            )?;
            let dest = m["space"].as_str().filter(|v| !v.is_empty());
            need(
                row.owner == u.id
                    && row.parent.is_empty()
                    && dest.is_none_or(|v| s.spaces.get(v).is_some_and(|role| *role >= EDIT)),
            )?;
            if let Some(id) = dest {
                need(found(
                    db,
                    "SELECT 1 FROM spaces WHERE id=? AND kind='space'",
                    [id],
                )?)?;
            }
            db.execute("UPDATE pages SET space=? WHERE id=?", params![dest, pid])?;
        }
        "link" | "web-link" => publish(s, pid, m, cmd == "web-link")?,
        "transfer" => {
            need(row.owner == u.id && target != u.id)?;
            let recipient = sharing_target(db, target)?;
            need(recipient.member())?;
            if !row.parent.is_empty() {
                let other = s.for_user(recipient)?;
                ensure(
                    !other.hidden(&row.parent) && other.role(&row.parent) >= EDIT,
                    422,
                    "接收人需要父页面的编辑权限，请先授权或将此页移到顶层",
                )?;
            }
            // Include database records, but never transfer another author's pages.
            let owned = db
                .prepare(
                    "WITH RECURSIVE edges(parent,child) AS (
                        SELECT parent,id FROM pages WHERE parent IS NOT NULL
                        UNION ALL SELECT dbs.page,pages.id FROM pages JOIN dbs ON pages.dbid=dbs.id
                    ), subtree(id) AS (
                        SELECT ? UNION SELECT child FROM edges JOIN subtree ON edges.parent=subtree.id
                    )
                    SELECT pages.id FROM pages JOIN subtree USING(id) WHERE owner=?",
                )?
                .query_map(params![pid, u.id], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            for item in owned {
                db.execute("UPDATE pages SET owner=? WHERE id=?", [target, &item])?;
                db.execute("DELETE FROM invites WHERE pid=?", [&item])?;
                db.execute("DELETE FROM acl WHERE pid=? AND subject=?", [&item, target])?;
                db.execute("DELETE FROM requests WHERE pid=? AND user=?", [&item, target])?;
                db.execute(
                    "DELETE FROM sessions WHERE share IN (SELECT id FROM access_links WHERE pid=?)",
                    [&item],
                )?;
                db.execute("DELETE FROM web_links WHERE pid=?", [&item])?;
                db.execute("DELETE FROM links WHERE pid=?", [&item])?;
            }
            db.execute(
                "INSERT OR REPLACE INTO acl VALUES(?,?,?)",
                params![pid, u.id, EDIT],
            )?;
        }
        "rules" => set_rules(s, pid, m)?,
        _ => return Err(missing()),
    }
    bump(db)?;
    audit(db, &u.id, cmd, pid)?;
    Ok(json!({}))
}
