//! The same WAL, zlib history and media indexes as the existing team site.
//! Every mutation is called inside a single BEGIN IMMEDIATE transaction.
use crate::{
    common::*,
    projection::{self, assets},
    schema,
    scope::Scope,
};
use flate2::{read::ZlibDecoder, write::ZlibEncoder, Compression};
use std::io::{Read, Write};
pub fn historical(db: &Db, kind: &str, key: &str, rev: i64, cap: usize) -> Result<J> {
    let data = maybe::<Vec<u8>>(
        db,
        "SELECT data FROM versions WHERE kind=? AND id=? AND rev=? AND data IS NOT NULL",
        params![kind, key, rev],
    )?
    .ok_or_else(|| err(409, "历史版本不可用，请重新加载"))?;
    let mut buf = Vec::new();
    ZlibDecoder::new(&data[..])
        .take(cap as u64 + 1)
        .read_to_end(&mut buf)?;
    ensure(buf.len() <= cap, 409, "历史版本过大")?;
    Ok(serde_json::from_slice(&buf)?)
}
pub fn persist(db: &Db, kind: &str, id: &str, d: &J, rev: i64, owner: &str) -> Result<()> {
    persist_in_space(db, kind, id, d, rev, owner, None)
}
fn persist_in_space(
    db: &Db,
    kind: &str,
    id: &str,
    d: &J,
    rev: i64,
    owner: &str,
    space: Option<&str>,
) -> Result<()> {
    schema::record(kind, d)?;
    let body = dump(d);
    if kind == "pages" {
        db.execute("INSERT INTO pages(id,parent,dbid,owner,space,trash,sort,rev,data) VALUES(?,?,?,?,?,?,(SELECT COALESCE(MAX(sort),0)+1 FROM pages),?,?) ON CONFLICT(id) DO UPDATE SET parent=excluded.parent,dbid=excluded.dbid,space=CASE WHEN excluded.parent IS NULL AND pages.parent IS NULL THEN pages.space END,trash=excluded.trash,rev=excluded.rev,data=excluded.data",params![id,d["parent"].as_str(),d["db"].as_str(),owner,space,d["trash"].yes(),rev,body])?;
        db.execute(
            "INSERT OR IGNORE INTO creators VALUES(?,(SELECT uid FROM events WHERE rev=?))",
            params![id, rev],
        )?;
        db.execute("DELETE FROM refs WHERE pid=?", [id])?;
        for a in assets(d) {
            db.execute("INSERT INTO refs VALUES(?,?)", [id, a])?;
            db.execute(
                "INSERT INTO version_refs VALUES(?,?,?)",
                params![id, a, rev],
            )?;
            db.execute(
                "UPDATE media SET stamp=0 WHERE asset=? AND user=?",
                [a, owner],
            )?;
        }
    } else {
        db.execute("INSERT INTO dbs VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET rev=excluded.rev,data=excluded.data",params![id,d["page"].s(),rev,body])?;
    }
    let mut z = ZlibEncoder::new(Vec::new(), Compression::new(3));
    z.write_all(body.as_bytes())?;
    db.execute(
        "INSERT INTO versions VALUES(?,?,?,?)",
        params![kind, id, rev, z.finish()?],
    )?;
    if rev % 20 == 0 {
        db.execute("DELETE FROM versions WHERE kind=? AND id=? AND rev NOT IN (SELECT rev FROM versions WHERE kind=? AND id=? ORDER BY rev DESC LIMIT 120) AND rev NOT IN (SELECT MAX(v.rev) FROM versions v JOIN events e ON e.rev=v.rev WHERE v.kind=? AND v.id=? AND stamp>? GROUP BY stamp/86400000)",params![kind,id,kind,id,kind,id,now()-90*DAY])?;
        if kind == "pages" {
            db.execute("DELETE FROM version_refs WHERE pid=? AND rev NOT IN (SELECT rev FROM versions WHERE kind='pages' AND id=?)",[id,id])?;
        }
    }
    Ok(())
}
pub fn seed(db: &Db, user: &str) -> Result<()> {
    let stamp = now();
    let id = hex::encode(rand::random::<[u8; 16]>());
    let initial=[("text","在这里写下你的第一条笔记。"),("text",""),("h2","和别人一起写"),("text","点击右上角的「分享」，邀请协作者，或为这一页创建公开链接。"),("text",""),("h2","试试 AI"),("text","选中这段文字，使用 AI 校对、解释或重新组织内容。你可以在「设置 → AI 与模型」里添加自己的服务商。")];
    let blocks=initial.into_iter().map(|(typ,text)|json!({"type":typ,"html":text,"depth":0,"id":hex::encode(rand::random::<[u8;16]>())})).collect::<Vec<_>>();
    let data = json!({"id":id,"parent":null,"title":"欢迎使用星念笔记","icon":"🧭","created":stamp,"updated":stamp,"blocks":blocks,"props":{}});
    let rev = event(db, user, "创建个人空间")?;
    persist(db, "pages", &id, &data, rev, user)?;
    bump(db)
}
pub fn history(s: &Scope, m: &J) -> Result<J> {
    let pid = m["page"].s();
    let db = s.db;
    need(!s.u.public() && s.role(pid) == FULL)?;
    if let Some(bid) = m.get("block") {
        ensure(ident(bid.s()), 422, "区块标识无效")?;
        let mut st=db.prepare_cached("SELECT v.rev,v.data,e.stamp,u.name FROM versions v JOIN events e ON e.rev=v.rev LEFT JOIN users u ON u.id=e.uid WHERE v.id=? AND v.kind='pages' ORDER BY v.rev DESC LIMIT 25")?;
        let mut rows = st.query([pid])?;
        let mut edit = J::Null;
        let mut last = J::Null;
        let mut page_rev = 0;
        let mut left: usize = 12 << 20;
        let mut scanned = 0;
        while let Some(r) = rows.next()? {
            // One lookahead row distinguishes a creation from a truncated search.
            if scanned == 24 {
                return Ok(json!({"edit":null}));
            }
            scanned += 1;
            let Some(data) = r.get::<_, Option<Vec<u8>>>(1)? else {
                return Ok(json!({"edit":edit}));
            };
            let mut buf = Vec::new();
            ZlibDecoder::new(&data[..])
                .take((left + 1) as u64)
                .read_to_end(&mut buf)?;
            if buf.len() > left {
                return Ok(json!({"edit":null}));
            }
            left -= buf.len();
            let p: J = serde_json::from_slice(&buf)?;
            let Some(b) = p["blocks"].items().iter().find(|b| b["id"] == *bid) else {
                return Ok(json!({"edit":edit}));
            };
            if last.is_null() {
                last = b.clone();
                page_rev = r.get::<_, i64>(0)?;
            } else if &last != b {
                return Ok(json!({"edit":edit}));
            }
            edit = json!({"stamp":r.get::<_,i64>(2)?,"name":r.get::<_,Option<String>>(3)?,"pageRev":page_rev});
        }
        return Ok(json!({"edit":edit}));
    }
    if !m["rev"].is_null() {
        return Ok(
            json!({"history":projection::project_page(s,historical(db,"pages",pid,m["rev"].n(),64<<20)?)?}),
        );
    }
    let limit = if m["latest"] == true { 1 } else { 200 };
    Ok(
        json!({"history":all(db,"SELECT v.rev,e.label,e.stamp,u.name FROM versions v JOIN events e ON e.rev=v.rev LEFT JOIN users u ON u.id=e.uid WHERE v.id=? AND v.kind='pages' ORDER BY v.rev DESC LIMIT ?",params![pid,limit])?}),
    )
}

fn purge(db: &Db, kind: &str, k: &str, rev: i64) -> Result<()> {
    if kind == "pages" {
        db.execute("DELETE FROM pages WHERE id=?", [k])?;
        for t in [
            "refs",
            "version_refs",
            "creators",
            "ai_private",
            "acl",
            "links",
            "web_links",
            "invites",
            "watch",
            "discussion",
            "requests",
            "inbox",
        ] {
            db.execute(&format!("DELETE FROM {t} WHERE pid=?"), [k])?;
        }
    } else {
        db.execute("DELETE FROM dbs WHERE id=?", [k])?;
        db.execute("DELETE FROM rules WHERE dbid=?", [k])?;
    }
    db.execute("DELETE FROM versions WHERE kind=? AND id=?", [kind, k])?;
    db.execute(
        "INSERT INTO versions VALUES(?,?,?,NULL)",
        params![kind, k, rev],
    )?;
    Ok(())
}
fn stage(s: &Scope, m: &J, strict: bool, created: &J) -> Result<(J, J, bool)> {
    let delta = &m["delta"];
    let vs = &m["versions"];
    let mut policy = false;
    let mut pending = json!({"pages":{},"dbs":{}});
    let mut before = json!({});
    let layouts = crate::overlay::relation_layouts(s, &delta["dbs"]);
    let mut checked_sources = HashSet::new();
    for kind in ["pages", "dbs"] {
        let page = kind == "pages";
        for (id, data) in delta[kind].entries() {
            need(ident(id))?;
            let exists = !created[kind][id].yes();
            let base = &vs[kind][id];
            if exists {
                need(if page {
                    s.role(id) > 0
                } else {
                    s.db_role(id) > 0
                })?;
            }
            if data.is_null() {
                need(exists && !s.u.public())?;
                ensure(
                    *base
                        == if page {
                            s.cat.page_rev(id).ok_or_else(denied)?
                        } else {
                            s.cat.dbs[id].rev
                        },
                    409,
                    "内容已有更新，请重新确认删除",
                )?;
                if page {
                    let row = &s.cat.pages[id];
                    let did = &row.dbid;
                    let purging = !did.is_empty()
                        && delta["dbs"].get(did) == Some(&J::Null)
                        && s.db_role(did) == FULL;
                    ensure(
                        (row.owner == s.u.id || purging) && s.hidden(id),
                        403,
                        "请先放入回收站",
                    )?;
                } else {
                    need(
                        s.db_role(id) == FULL
                            && (raw(s.db, kind, id)?["trash"].yes()
                                || delta["pages"].get(&s.cat.dbs[id].page) == Some(&J::Null)),
                    )?;
                }
                pending[kind][id] = J::Null;
                policy = true;
                continue;
            }
            ensure(
                data.is_object() && data["id"] == id.as_str(),
                422,
                "ID 不匹配",
            )?;
            let mut d = data.clone();
            if !exists {
                ensure(!base.yes(), 409, "内容已被移除")?;
                ensure(
                    !found(
                        s.db,
                        "SELECT 1 FROM versions WHERE kind=? AND id=?",
                        [kind, id],
                    )?,
                    409,
                    "无法重用已删除的 ID",
                )?;
                if page && d["db"].yes() {
                    let did = d["db"].s();
                    if let Some(table) = s.cat.dbs.get(did) {
                        if s.db_role(did) < FULL && checked_sources.insert(&table.page) {
                            ensure(!raw(s.db, "pages", &table.page)?["locked"].yes(), 403, "页面已锁定")?;
                        }
                    }
                }
                policy |= page && d["trash"].yes();
            } else {
                let cur = if page {
                    s.cat.page_rev(id).ok_or_else(denied)?
                } else {
                    s.cat.dbs[id].rev
                };
                let base = base.as_i64().ok_or_else(|| err(409, "请刷新后再试"))?;
                let old = raw(s.db, kind, id)?;
                let view = projection::project(s, kind, old.clone())?;
                if base != cur {
                    ensure(!strict, 409, "内容已变化，请重新预览")?;
                    let prev =
                        projection::project(s, kind, historical(s.db, kind, id, base, 64 << 20)?)?;
                    ensure(!page || !view["trash"].yes() || prev["trash"].yes(), 409, "页面已移入回收站")?;
                    d = crate::rich::merge(&prev, &d, &view)?;
                }
                schema::record(kind, &d)?;
                d = crate::overlay::overlay(s, kind, &old, &view, d, created, &layouts)?;
                if page {
                    // Source-page locks also apply to in-flight property edits.
                    // A locked view or a database structure lock is different.
                    if old["db"].yes() && d["props"] != old["props"] && s.role(id) < FULL {
                        let source = &s.cat.dbs.get(old["db"].s()).ok_or_else(denied)?.page;
                        if checked_sources.insert(source) {
                            ensure(
                                !raw(s.db, "pages", source)?["locked"].yes(),
                                403,
                                "页面已锁定",
                            )?;
                        }
                    }
                    policy |= !equal_keys(&d, &old, &["parent", "trash", "db"]);
                    if let Some(rule) = s.cat.rules.get(d["db"].s()) {
                        let k = rule["person"].s();
                        if !k.is_empty() && d["props"][k] != old["props"][k] {
                            policy = true;
                        }
                    }
                }
                let same = d == old;
                if page {
                    before[id] = old;
                }
                if same {
                    continue;
                }
            }
            schema::record(kind, &d)?;
            pending[kind][id] = d;
        }
    }
    policy |= crate::reach::preserve(s, &before, &mut pending)?;
    Ok((pending, before, policy))
}
// Only the pending parent links differ from the catalog. Keep validating
// against the complete tree even when the change is one keystroke.
struct Parents<'a> {
    base: &'a crate::scope::Catalog,
    links: HashMap<String, Option<String>>,
}
impl<'a> Parents<'a> {
    fn get(&self, id: &str) -> Option<&str> {
        match self.links.get(id) {
            Some(value) => value.as_deref(),
            None => self.base.pages.get(id).map(|p| p.parent.as_str()),
        }
    }
    fn contains_key(&self, id: &str) -> bool {
        self.get(id).is_some()
    }
    fn keys(&self) -> impl Iterator<Item = &String> {
        self.base
            .pages
            .keys()
            .filter(|id| !self.links.contains_key(*id))
            .chain(
                self.links
                    .iter()
                    .filter_map(|(id, v)| v.as_ref().map(|_| id)),
            )
    }
    fn has_child(&self, id: &str) -> bool {
        self.keys().any(|k| self.get(k) == Some(id))
    }
}
fn db_of<'a>(s: &'a Scope, pages: &'a J, k: &str) -> &'a str {
    if let Some(p) = pages.get(k) {
        p["db"].s()
    } else {
        s.cat.pages.get(k).map_or("", |p| p.dbid.as_str())
    }
}
pub(crate) const SCHEMA_VALUE_CONFLICT: &str =
    "该属性仍有受保护或未同步的记录值，无法直接删除或更改";
const SCHEMA_RESIDUE_CONFLICT: &str = "该属性标识存在未清理的历史记录值，请使用新属性";

fn valid_date_str(s: &str) -> bool {
    static FORM: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"^[0-9]{4}-[0-9]{2}-[0-9]{2}(?:[T ][0-9]{2}:[0-9]{2}",
            r"(?::[0-9]{2}(?:\.[0-9]+)?)?(?:Z|[+-](?:[01][0-9]|2[0-3]):?[0-5][0-9])?)?$"
        ))
        .unwrap()
    });
    FORM.is_match(s)
        && !s.starts_with("0000")
        && boundless_formula::date::parse_date_str(s, 0).is_ok()
}

// Check an existing value under its new meaning even if the JSON itself did not change.
fn validate_conversion(
    s: &Scope,
    pages: &J,
    created: &J,
    col: &J,
    value: &J,
    changed: bool,
) -> Result<()> {
    let typ = col["type"].s();
    if matches!(typ, "created" | "updated" | "id" | "formula" | "rollup") {
        return ensure(value.is_null() || value == "", 409, SCHEMA_VALUE_CONFLICT);
    }
    if let Err(e) = schema::cell(col, value) {
        return Err(if changed {
            e
        } else {
            err(409, SCHEMA_VALUE_CONFLICT)
        });
    }
    if schema::empty_prop(value) {
        return Ok(());
    }
    let valid = match typ {
        "date" if value.is_string() => valid_date_str(value.s()),
        "date" => {
            let (start, end) = (value["start"].s(), value["end"].s());
            valid_date_str(start) && (end.is_empty() || valid_date_str(end) && start <= end)
        }
        "relation" => {
            let target = col["target"].s();
            !target.is_empty()
                && map_strings(value).all(|id| {
                    ident(id)
                        && (s.role(id) > 0 || created["pages"][id].yes())
                        && db_of(s, pages, id) == target
                })
        }
        "person" => {
            let mut ok = true;
            for id in map_strings(value) {
                if !ident(id)
                    || !found(
                        s.db,
                        "SELECT 1 FROM users WHERE id=? AND disabled=0 AND kind!='anonymous'",
                        [id],
                    )?
                {
                    ok = false;
                    break;
                }
            }
            ok
        }
        _ => true,
    };
    ensure(
        valid,
        if changed { 422 } else { 409 },
        SCHEMA_VALUE_CONFLICT,
    )
}

// Only used when a protected blank has outlived its original representation.
// Allow an undo to return to the definition it had just before the column was deleted.
fn previous_columns(db: &Db, did: &str) -> Result<HashMap<String, J>> {
    let Some(rev) = maybe::<i64>(
        db,
        "SELECT rev FROM versions WHERE kind='dbs' AND id=? ORDER BY rev DESC LIMIT 1 OFFSET 1",
        [did],
    )?
    else {
        return Ok(HashMap::new());
    };
    let prev = historical(db, "dbs", did, rev, 64 << 20)?;
    Ok(prev["columns"]
        .items()
        .iter()
        .map(|c| (c["id"].s().to_owned(), c.clone()))
        .collect())
}

fn validate_column_changes(s: &Scope, did: &str, d: &J, pages: &J, created: &J) -> Result<()> {
    let prev = s.columns(did)?;
    let next = d["columns"]
        .items()
        .iter()
        .map(|c| (c["id"].s(), c))
        .collect::<HashMap<_, _>>();
    let removed = prev
        .keys()
        .map(String::as_str)
        .filter(|id| !next.contains_key(id))
        .collect::<Vec<_>>();
    let mut added = Vec::new();
    let mut conversions = Vec::new();
    let mut narrowed = Vec::new();
    for (&id, &col) in &next {
        let Some(old) = prev.get(id) else {
            added.push((id, col));
            continue;
        };
        let typ = col["type"].s();
        if old["type"] != col["type"] || typ == "relation" && old["target"] != col["target"] {
            conversions.push((id, old["type"].s(), col));
        } else if matches!(typ, "select" | "status" | "multi") && old["options"] != col["options"] {
            let keep = col["options"]
                .items()
                .iter()
                .map(|o| o["name"].s())
                .collect::<HashSet<_>>();
            let dropped = old["options"]
                .items()
                .iter()
                .map(|o| o["name"].s())
                .filter(|name| !keep.contains(name))
                .collect::<HashSet<_>>();
            if !dropped.is_empty() {
                narrowed.push((id, dropped));
            }
        }
    }
    if removed.is_empty() && added.is_empty() && conversions.is_empty() && narrowed.is_empty() {
        return Ok(());
    }

    let mut previous = None;
    let mut check_row = |rid: &str, before: &J, after: &J| -> Result<()> {
        let (old_props, props) = (&before["props"], &after["props"]);
        for &id in &removed {
            ensure(schema::empty_prop(&props[id]), 409, SCHEMA_VALUE_CONFLICT)?;
        }
        for &(id, col) in &added {
            // ID reuse must never expose old values, including in a restored row.
            let old = &old_props[id];
            if old.is_null() {
                continue;
            }
            ensure(schema::empty_prop(old), 409, SCHEMA_RESIDUE_CONFLICT)?;
            if schema::blank_for_other_type(col["type"].s(), old) {
                if previous.is_none() {
                    previous = Some(previous_columns(s.db, did)?);
                }
                ensure(
                    previous.as_ref().and_then(|p| p.get(id)) == Some(col),
                    409,
                    SCHEMA_RESIDUE_CONFLICT,
                )?;
                continue;
            }
            if props[id] == *old {
                validate_conversion(s, pages, created, col, old, false)?;
            }
        }
        for &(id, typ, col) in &conversions {
            let (old, value) = (&old_props[id], &props[id]);
            let changed = old != value;
            if !changed && schema::empty_prop(old) {
                continue;
            }
            if !schema::empty_prop(old) {
                let locked = before["locked"].yes() && s.role(rid) < FULL;
                ensure(
                    s.can_write(rid) && s.column(did, id) >= CONTENT && !locked,
                    409,
                    SCHEMA_VALUE_CONFLICT,
                )?;
                if typ == "relation" {
                    ensure(old.is_array(), 409, SCHEMA_VALUE_CONFLICT)?;
                    for target in map_strings(old) {
                        ensure(
                            s.role(target) > 0 || crate::overlay::purged_target(s, did, target)?,
                            409,
                            SCHEMA_VALUE_CONFLICT,
                        )?;
                    }
                }
                if matches!(typ, "relation" | "person") && col["type"] != typ {
                    ensure(changed, 409, SCHEMA_VALUE_CONFLICT)?;
                }
            }
            validate_conversion(s, pages, created, col, value, changed)?;
        }
        for (id, dropped) in &narrowed {
            let value = &props[*id];
            let still_used = value.as_str().is_some_and(|x| dropped.contains(x))
                || map_strings(value).any(|x| dropped.contains(x));
            ensure(!still_used, 409, SCHEMA_VALUE_CONFLICT)?;
        }
        Ok(())
    };
    // Read all source rows, including trash, in the same write transaction.
    // Linked views on other people's pages cannot veto the source operation.
    let mut st =
        s.db.prepare_cached("SELECT id,data FROM pages WHERE dbid=?")?;
    let mut rows = st.query([did])?;
    while let Some(row) = rows.next()? {
        let id = row.get::<_, String>(0)?;
        let post = pages.get(&id);
        if post.is_some_and(J::is_null) {
            continue;
        }
        let old = parse(&row.get::<_, String>(1)?)?;
        check_row(&id, &old, post.unwrap_or(&old))?;
    }
    for (id, row) in pages.entries() {
        if created["pages"][id].yes() && row["db"] == did {
            check_row(id, &J::Null, row)?;
        }
    }
    Ok(())
}
fn validate_dbs(s: &Scope, pending: &mut J, created: &J, parents: &Parents) -> Result<bool> {
    let mut policy = false;
    let mut pages = pending["pages"].take();
    for (did, d) in pending["dbs"].map_mut()? {
        if d.is_null() {
            ensure(
                !parents.keys().any(|k| db_of(s, &pages, k) == did),
                422,
                "请同时处理数据库记录",
            )?;
            continue;
        }
        let root = d["page"].s();
        if created["dbs"][did].yes() {
            need(!s.u.public() && (created["pages"][root].yes() || s.role(root) >= EDIT))?;
        }
        need(parents.contains_key(root))?;
        let rows = map_strings(&d["order"])
            .chain(map_strings(&d["templates"]))
            .collect::<HashSet<_>>();
        for k in &rows {
            ensure(db_of(s, &pages, k) == did, 422, "记录所属数据库不正确")?;
        }
        if s.cat.dbs.contains_key(did) {
            let old = raw(s.db, "dbs", did)?;
            for k in map_strings(&old["order"])
                .chain(map_strings(&old["templates"]))
                .filter(|k| !rows.contains(k))
            {
                ensure(
                    !parents.contains_key(k) || pages[k]["trash"].yes(),
                    422,
                    "不能直接移除记录",
                )?;
            }
            let mut seq = old["seq"].n();
            for pid in map_strings(&d["order"]) {
                if created["pages"][pid].yes() {
                    seq += 1;
                    pages[pid]["num"] = seq.into();
                }
            }
            d["seq"] = seq.max(d["seq"].n()).into();
            if d["columns"] != old["columns"] {
                policy = true;
                let types = d["columns"]
                    .items()
                    .iter()
                    .map(|c| (c["id"].s(), c["type"].s()))
                    .collect::<HashMap<_, _>>();
                if let Some(rule) = s.cat.rules.get(did) {
                    let field = rule["person"].s();
                    if !field.is_empty() && field != "@creator" {
                        ensure(
                            types.get(field) == Some(&"person"),
                            409,
                            "需要先解除人员权限规则",
                        )?;
                    }
                    ensure(
                        rule["columns"]
                            .entries()
                            .iter()
                            .all(|(k, spec)| types.contains_key(k.as_str())
                                || *spec == json!({"default":EDIT,"grants":{}})),
                        409,
                        "需要先解除列权限规则",
                    )?;
                }
                validate_column_changes(s, did, d, &pages, created)?;
            }
        }
        ensure(assets(d).is_empty(), 422, "附件应放在实际页面或记录中")?;
    }
    pending["pages"] = pages;
    Ok(policy)
}
fn validate_pages(
    s: &Scope,
    pending: &mut J,
    before: &J,
    created: &J,
    parents: &Parents,
) -> Result<()> {
    let pages = &pending["pages"];
    let mut assignments = Vec::new();
    let mut tables = HashMap::new();
    for (k, d) in pages.entries() {
        if d.is_null() {
            ensure(!parents.has_child(k), 422, "请同时处理所有子页面")?;
            ensure(
                !s.cat
                    .dbs
                    .iter()
                    .any(|(did, db)| db.page == *k && pending["dbs"].get(did) != Some(&J::Null)),
                422,
                "请同时处理页面内的数据库",
            )?;
            continue;
        }
        let parent = d["parent"].s();
        let did = d["db"].s();
        let new = created["pages"][k].yes();
        let old = &before[k];
        let old_files = assets(old);
        for asset in assets(d).difference(&old_files) {
            ensure(
                projection::can_download(s, asset)?,
                403,
                "没有此附件的使用权限",
            )?;
            if s.u.public() {
                need(s.link["uploads"].yes())?;
            }
        }
        if new || d["parent"] != old["parent"] {
            if parent.is_empty() {
                need(s.u.member() && did.is_empty())?;
            } else {
                need(parents.contains_key(parent))?;
                if !created["pages"][parent].yes() {
                    need(s.role(parent) >= if did.is_empty() { EDIT } else { CONTENT })?;
                }
                let mut seen = HashSet::from([k.as_str()]);
                let mut dest = parent;
                while !dest.is_empty() {
                    ensure(
                        seen.len() < 128 && seen.insert(dest) && parents.contains_key(dest),
                        422,
                        "页面循环嵌套",
                    )?;
                    dest = parents.get(dest).ok_or_else(denied)?;
                }
            }
            if s.u.public() {
                need(new && !did.is_empty() && s.link["records"].yes() && !d["template"].yes())?;
            }
            if new && !s.u.member() {
                need(!d["comments"].yes() && !d["trash"].yes() && !d["locked"].yes())?;
            }
        }
        if !did.is_empty() {
            let data = if let Some(d) = pending["dbs"].get(did) {
                d
            } else {
                if !tables.contains_key(did) {
                    tables.insert(did, raw(s.db, "dbs", did)?);
                }
                &tables[did]
            };
            need(data.is_object() && (data["page"] == parent || db_of(s, pages, parent) == did))?;
            if new {
                need(created["dbs"][did].yes() || s.db_role(did) >= CONTENT)?;
                ensure(
                    map_strings(&data["order"])
                        .chain(map_strings(&data["templates"]))
                        .any(|id| k == id),
                    422,
                    "记录缺少数据库索引",
                )?;
                need(
                    !d["template"].yes()
                        || created["dbs"][did].yes()
                        || s.db_role(did) >= EDIT && !s.u.public(),
                )?;
            }
            for (key, v) in d["props"].entries() {
                if !new && old["props"].get(key) == Some(v) {
                    continue;
                }
                let col = data["columns"]
                    .items()
                    .iter()
                    .find(|c| c["id"] == key.as_str())
                    .filter(|_| s.column(did, key) >= CONTENT)
                    .ok_or_else(|| err(403, "没有权限修改这个字段"))?;
                schema::cell(col, v)?;
                match col["type"].s() {
                    "person" => {
                        need(!s.u.public() && v.is_array())?;
                        for id in map_strings(v) {
                            need(ident(id)&&found(s.db,"SELECT 1 FROM users WHERE id=? AND disabled=0 AND kind!='anonymous'",[id])?)?;
                        }
                    }
                    "relation" => {
                        need(v.is_array())?;
                        let original = string_set(&old["props"][key]);
                        for id in map_strings(v) {
                            need(
                                ident(id)
                                    && (original.contains(id)
                                        || (s.role(id) > 0 || created["pages"][id].yes())
                                            && col["target"] == db_of(s, pages, id)),
                            )?;
                        }
                    }
                    _ => (),
                }
            }
            if let Some(rule) = s.cat.rules.get(did).filter(|r| {
                new && s.db_role(did) < FULL && r["onlyAssigned"].yes() && r["person"].yes()
            }) {
                ensure(!s.u.public(), 403, "此数据库只允许有负责人的记录")?;
                if rule["person"] != "@creator" {
                    assignments.push((k.clone(), rule["person"].s().to_owned()));
                }
            }
        }
        if new {
            for b in d["blocks"].items() {
                need(
                    !b["html"]
                        .s()
                        .to_ascii_lowercase()
                        .contains(crate::refs::MARK),
                )?;
                if b["type"] == "table" {
                    for row in b["cells"].items() {
                        need(
                            !row.items()
                                .iter()
                                .any(|v| v.s().to_ascii_lowercase().contains(crate::refs::MARK)),
                        )?;
                    }
                }
                match b["type"].s() {
                    "database" => need(
                        !s.u.public()
                            && (created["dbs"][b["db"].s()].yes() || s.db_role(b["db"].s()) > 0),
                    )?,
                    "page" | "link" => need(
                        !s.u.public()
                            && (created["pages"][b["page"].s()].yes() || s.role(b["page"].s()) > 0),
                    )?,
                    _ => (),
                }
            }
        }
    }
    for (k, field) in assignments {
        pending["pages"][k]["props"][field] = json!([s.u.id]);
    }
    Ok(())
}

fn preferences(s: &Scope, delta: &J, created: &J, parents: &Parents) -> Result<bool> {
    let db = s.db;
    let u = &s.u;
    let mut reorder = false;
    if let Some(order) = delta.get("page_order").filter(|_| u.member()) {
        need(order.is_array() && map_strings(order).all(ident))?;
        // Promoting a child and placing it among roots is one operation.
        // Only reorder existing pages that the member owns after the move.
        let roots = s
            .cat
            .pages
            .iter()
            .filter(|(id, p)| p.owner == u.id && parents.get(id).is_some_and(|x| x.is_empty()))
            .map(|(id, _)| id.as_str())
            .collect::<Vec<_>>();
        let mine = roots.iter().copied().collect::<HashSet<_>>();
        let next = map_strings(order)
            .filter(|id| mine.contains(id))
            .collect::<Vec<_>>();
        if next != roots
            && next.len() == roots.len()
            && next.iter().copied().collect::<HashSet<_>>() == mine
        {
            let mut q = db.prepare_cached(
                "UPDATE pages SET sort=? WHERE id=? AND owner=? AND parent IS NULL",
            )?;
            for (i, id) in next.iter().enumerate() {
                q.execute(params![i, id, u.id])?;
            }
            reorder = true;
        }
    }
    if let Some(name) = delta.get("name") {
        need(u.admin())?;
        db.execute(
            "UPDATE meta SET v=? WHERE k='name'",
            [text(name, 100, false)?],
        )?;
    }
    if !u.public() && (delta.get("home").is_some() || delta.get("favorites").is_some()) {
        let mut p = prefs(db, &u.id)?;
        let ok = |k: &J| s.role(k.s()) > 0 || created["pages"][k.s()].yes();
        if let Some(home) = delta.get("home") {
            need(home.is_null() || ok(home))?;
            p["home"] = home.clone();
        }
        if let Some(fav) = delta.get("favorites") {
            need(fav.is_array())?;
            p["favorites"] = J::Array(fav.items().iter().filter(|k| ok(k)).cloned().collect());
        }
        set_prefs(db, &u.id, &p)?;
    }
    Ok(reorder)
}
#[derive(Debug)]
pub struct Saved {
    pub rev: i64,
    pub duplicate: bool,
}
// Keep the original fingerprint column readable by earlier releases.
// The extra digest in the private receipt ignores outer JSON key order only.
#[derive(Default)]
struct SubmissionFingerprint {
    exact: String,
    envelope: String,
}

// Only the browser carries an unprefixed request id. Match the exact
// submitted message before a live rebase can change its versions or delta.
fn submission(s: &Scope, m: &J) -> Result<(SubmissionFingerprint, Option<Saved>)> {
    let db = s.db;
    let u = &s.u;
    schema::validate(m, 0)?;
    let delta = &m["delta"];
    ensure(
        ensure_keys(
            delta,
            &["name", "home", "favorites", "page_order", "pages", "dbs"],
        ) && m.get("versions").is_none_or(J::is_object)
            && ["pages", "dbs"].iter().all(|k| {
                [delta, &m["versions"]]
                    .iter()
                    .all(|v| v.get(*k).is_none_or(J::is_object))
            }),
        422,
        "提交格式无效",
    )?;
    let rid = m["request"].s();
    let mut fingerprint = SubmissionFingerprint::default();
    if m.get("request").is_some_and(|v| !v.is_null()) {
        need(ident(rid))?;
        // A relay can place "action" before the other envelope fields.
        // Preserve order within the delta (e.g. creation order and Y.Map operations).
        let envelope: std::collections::BTreeMap<_, _> = m.entries().iter().collect();
        fingerprint = SubmissionFingerprint {
            exact: digest(dump(m)),
            envelope: digest(serde_json::to_vec(&envelope)?),
        };
        if let Some(prior) = one(
            db,
            "SELECT fingerprint,result FROM receipts WHERE uid=? AND request=?",
            params![u.id, rid],
        )? {
            let result = parse(prior["result"].s())?;
            ensure(
                prior["fingerprint"] == fingerprint.exact
                    || result["envelope"] == fingerprint.envelope,
                409,
                "操作标识已使用",
            )?;
            return Ok((
                fingerprint,
                Some(Saved {
                    rev: result["rev"].n(),
                    duplicate: true,
                }),
            ));
        }
    }

    Ok((fingerprint, None))
}

fn create_in_space(s: &Scope, m: &J) -> Result<Option<(String, String)>> {
    let Some(spec) = m.get("createInSpace").filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let obj = spec
        .as_object()
        .filter(|o| o.len() == 2 && o.contains_key("page") && o.contains_key("space"))
        .ok_or_else(|| err(400, "创建空间参数无效"))?;
    let page = obj["page"]
        .as_str()
        .filter(|v| ident(v))
        .ok_or_else(|| err(400, "创建空间参数无效"))?;
    let space = obj["space"]
        .as_str()
        .filter(|v| ident(v))
        .ok_or_else(|| err(400, "创建空间参数无效"))?;
    let target = m["delta"]
        .get("pages")
        .and_then(J::as_object)
        .and_then(|pages| pages.get(page))
        .filter(|v| {
            v.is_object()
                && v.get("id").and_then(J::as_str) == Some(page)
                && v.get("parent").is_none_or(J::is_null)
                && v.get("db").is_none_or(J::is_null)
                && !v["trash"].yes()
        });
    ensure(target.is_some(), 400, "创建空间目标页面无效")?;
    need(!s.u.public() && s.u.member())?;
    ensure(
        !matches!(space, "private" | "mine" | "shared"),
        400,
        "目标不是团队空间",
    )?;
    need(s.spaces.get(space).is_some_and(|role| *role >= EDIT))?;
    let kind =
        maybe::<String>(s.db, "SELECT kind FROM spaces WHERE id=?", [space])?.ok_or_else(denied)?;
    ensure(kind == "space", 400, "目标不是团队空间")?;
    let exists =
        s.cat.pages.contains_key(page) || found(s.db, "SELECT 1 FROM pages WHERE id=?", [page])?;
    if exists {
        need(s.role(page) > 0)?;
        return Err(err(409, "仅新建页面可在提交时直接归入团队空间"));
    }
    Ok(Some((page.to_owned(), space.to_owned())))
}

pub fn save(s: &Scope, m: &J, strict: bool) -> Result<Saved> {
    let (fingerprint, replay) = submission(s, m)?;
    if let Some(saved) = replay {
        return Ok(saved);
    }
    let target_space = create_in_space(s, m)?;
    commit_checked(s, m, strict, fingerprint, target_space)
}

pub fn save_yjs(hub: &crate::live::Hub, s: &Scope, m: &mut J, ai: bool) -> Result<Saved> {
    // Fingerprint the exact request before hydrating the user's projection.
    let (fingerprint, replay) = submission(s, m)?;
    if let Some(saved) = replay {
        return Ok(saved);
    }
    let log = crate::y_document::expand(s, m)?;
    let target_space = create_in_space(s, m)?;
    if ai {
        crate::live::rebase(s, m)?;
        crate::live::guard(hub, s, &m["delta"])?;
    }
    let saved = commit_checked(s, m, false, fingerprint, target_space)?;
    crate::y_document::journal(s, m, saved.rev, log)?;
    Ok(saved)
}

pub fn save_inline(hub: &crate::live::Hub, s: &Scope, m: &mut J) -> Result<Saved> {
    need(!s.u.public())?;
    let (fingerprint, replay) = submission(s, m)?;
    if let Some(saved) = replay {
        return Ok(saved);
    }
    let target_space = create_in_space(s, m)?;
    crate::live::rebase(s, m)?;
    crate::live::guard(hub, s, &m["delta"])?;
    commit_checked(s, m, false, fingerprint, target_space)
}

fn commit_checked(
    s: &Scope,
    m: &J,
    strict: bool,
    fingerprint: SubmissionFingerprint,
    target_space: Option<(String, String)>,
) -> Result<Saved> {
    let db = s.db;
    let u = &s.u;
    let rid = m["request"].s();
    let delta = &m["delta"];
    let mut created = json!({"pages":{},"dbs":{}});
    for kind in ["pages", "dbs"] {
        for k in delta[kind].entries().keys() {
            if if kind == "pages" {
                !s.cat.pages.contains_key(k)
            } else {
                !s.cat.dbs.contains_key(k)
            } {
                created[kind][k] = true.into();
            }
        }
    }
    let (mut pending, before, mut policy) = stage(s, m, strict, &created)?;
    // New roots carry their own role, area and owner in the revision delta.
    // Invalidate the ACL epoch only for changes to existing permissions.
    let parents = Parents {
        base: &s.cat,
        links: pending["pages"]
            .entries()
            .iter()
            .map(|(id, page)| {
                (
                    id.clone(),
                    (!page.is_null()).then(|| page["parent"].s().to_owned()),
                )
            })
            .collect(),
    };
    policy |= validate_dbs(s, &mut pending, &created, &parents)?;
    validate_pages(s, &mut pending, &before, &created, &parents)?;
    let label = if let Some(v) = m.get("label") {
        text(v, 500, true)?
    } else {
        "编辑"
    };
    let rev = event(db, &u.id, label)?;
    for kind in ["pages", "dbs"] {
        for (k, d) in pending[kind].entries() {
            if d.is_null() {
                purge(db, kind, k, rev)?;
                continue;
            }
            let mut owner = &u.id;
            if kind == "pages" {
                if created[kind][k].yes() {
                    let mut parent = d["parent"].s();
                    while created[kind][parent].yes() {
                        parent = parents.get(parent).ok_or_else(denied)?;
                    }
                    if !parent.is_empty() {
                        owner = &s.cat.pages.get(parent).ok_or_else(denied)?.owner;
                    }
                } else {
                    crate::rich::anchors(db, k, &before[k], d)?;
                }
            }
            let space = target_space
                .as_ref()
                .and_then(|(pid, sid)| (kind == "pages" && k == pid).then_some(sid.as_str()));
            persist_in_space(db, kind, k, d, rev, owner, space)?;
            if owner != &u.id {
                for asset in assets(d) {
                    db.execute(
                        "UPDATE media SET stamp=0 WHERE user=? AND asset=?",
                        params![u.id, asset],
                    )?;
                }
            }
        }
    }
    policy |= preferences(s, delta, &created, &parents)?;
    if policy {
        bump(db)?;
    }
    if pending["pages"].yes() {
        crate::social::notify_edits(s, &pending["pages"], &before)?;
    }
    if !rid.is_empty() {
        db.execute(
            "INSERT INTO receipts VALUES(?,?,?,?)",
            params![
                u.id,
                rid,
                fingerprint.exact,
                dump(&json!({"rev":rev,"envelope":fingerprint.envelope}))
            ],
        )?;
        db.execute("DELETE FROM receipts WHERE uid=? AND instr(request, ':')=0 AND rowid NOT IN (SELECT rowid FROM receipts WHERE uid=? AND instr(request, ':')=0 ORDER BY rowid DESC LIMIT 512)",[&u.id,&u.id])?;
    }
    Ok(Saved {
        rev,
        duplicate: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{auth::account, site::Site};
    struct Lab(PathBuf);
    impl Drop for Lab {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn fixture() -> (Lab, Site, crate::site::Lease) {
        let root = std::env::temp_dir().join(format!("bnt-{}", uid()));
        let site = Site::open(root.clone(), String::new(), true).unwrap();
        let db = site.db().unwrap();
        db.execute_batch("INSERT INTO users(id,username,name,kind) VALUES('user','u1','U','owner'),('member','m1','M','member');").unwrap();
        (Lab(root), site, db)
    }
    fn page(k: &str, parent: Option<&str>, blocks: J) -> J {
        json!({"id":k,"title":k,"parent":parent,"blocks":blocks,"props":{},"created":1,"updated":2})
    }
    fn scope<'a>(site: &'a Site, db: &'a Db) -> Scope<'a> {
        Scope::new(site, db, account(db, "user").unwrap()).unwrap()
    }
    #[test]
    fn deletes_only_unreferenced_contents() {
        let (_temp, site, mut db) = fixture();
        tx(&mut db,true,|db|{
 let rev=event(db,"user","seed")?;
 persist(db,"pages","root",&page("root",None,json!([{"type":"toggle","id":"hdr"},{"type":"page","id":"1","page":"x","depth":1},{"type":"page","id":"2","page":"y","depth":1}])),rev,"user")?;
 for k in ["x","y"]{persist(db,"pages",k,&page(k,Some("root"),json!([])),rev,"user")?;}
 persist(db,"pages","private",&page("private",None,json!([{"id":"ref","type":"link","page":"x"}])),rev,"member")?;
 Ok(())}).unwrap();
        tx(&mut db,true,|db|{
 let s=scope(&site,db);
 assert_eq!(s.role("private"),0);
 let mut m=json!({"delta":{"pages":{"root":page("root",None,json!([]))}},"versions":{"pages":{"root":1,"x":1,"y":1}}});
 for k in ["x","y"]{let mut p=raw(db,"pages",k)?;p["trash"]=123.into();m["delta"]["pages"][k]=p;}
 save(&s,&m,false)?;
 assert_eq!(raw(db,"pages","x")?["trash"],J::Null);
 assert_eq!(raw(db,"pages","x")?["parent"],J::Null);
 assert_eq!(raw(db,"pages","y")?["trash"],123);
 assert_eq!(raw(db,"pages","root")?["blocks"],json!([]));
 Ok(())}).unwrap();
    }
    #[test]
    fn idle_connections_never_retain_a_transaction_or_an_old_file() {
        let (_temp, site, conn) = fixture();
        conn.execute_batch("BEGIN IMMEDIATE; INSERT INTO meta VALUES('not-committed','value')")
            .unwrap();
        drop(conn);
        let mut conn = site.db().unwrap();
        assert!(conn.is_autocommit());
        assert!(meta(&conn, "not-committed").unwrap().is_empty());
        tx(&mut conn, true, |d| {
            let r = event(d, "user", "first")?;
            persist(d, "pages", "one", &page("one", None, json!([])), r, "user")
        })
        .unwrap();
        let old = tx(&mut conn, false, |db| Ok(scope(&site, db).cat)).unwrap();
        drop(conn);
        let mut conn = site.db().unwrap();
        tx(&mut conn, true, |db| {
            let r = event(db, "user", "next")?;
            persist(db, "pages", "one", &page("one", None, json!([])), r, "user")?;
            assert_eq!(scope(&site, db).cat.page_rev("one"), Some(2));
            assert_eq!(
                site.catalog
                    .lock()
                    .unwrap()
                    .as_ref()
                    .unwrap()
                    .page_rev("one"),
                Some(1)
            );
            Ok(())
        })
        .unwrap();
        let current = tx(&mut conn, false, |db| Ok(scope(&site, db).cat)).unwrap();
        assert_eq!(old.page_rev("one"), Some(1));
        assert_eq!(current.page_rev("one"), Some(2));
        assert!(Arc::ptr_eq(&old.pages, &current.pages));
        drop(conn);
        let path = site.root.join("team.sqlite3");
        std::fs::rename(&path, site.root.join("old.sqlite3")).unwrap();
        std::fs::write(&path, []).unwrap();
        assert!(site.db().is_err());
    }

    #[test]
    fn rollback_cannot_publish_or_replay() {
        let (_temp, site, mut db) = fixture();
        let m = json!({"delta":{"pages":{"one":page("one",None,json!([])),"two":page("two",None,json!([]))}},"request":"test"});
        let res: Result<()> = tx(&mut db, true, |db| {
            save(&scope(&site, db), &m, false)?;
            assert_eq!(scope(&site, db).role("two"), FULL);
            Err(err(409, "rollback"))
        });
        assert!(res.is_err());
        drop(db);
        let mut db = site.db().unwrap();
        assert_eq!(scope(&site, &db).role("one"), 0);
        assert_eq!(current(&db).unwrap(), 0);
        for attempt in 0..2 {
            let res = tx(&mut db, true, |db| save(&scope(&site, db), &m, false)).unwrap();
            assert_eq!(res.duplicate, attempt == 1);
            assert_eq!(res.rev, 1);
        }
        let mut wrong = m;
        wrong["delta"]["pages"]["one"]["title"] = "other".into();
        assert_eq!(
            tx(&mut db, true, |db| save(&scope(&site, db), &wrong, false))
                .unwrap_err()
                .0,
            409
        );
        assert_eq!(current(&db).unwrap(), 1);
        assert_eq!(
            historical(&db, "pages", "two", 1, 65536).unwrap()["title"],
            "two"
        );
    }
}
