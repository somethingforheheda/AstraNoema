//! One data projection for sync, the editor, history, downloads and tools.
use crate::{common::*, refs, scope::Scope, site::Registry};
pub fn assets(v: &J) -> HashSet<&str> {
    fn walk<'a>(v: &'a J, set: &mut HashSet<&'a str>) {
        match v {
            J::Object(o) => {
                if let Some(asset) = v["asset"].as_str() {
                    set.insert(asset);
                }
                for c in o.values() {
                    walk(c, set)
                }
            }
            J::Array(a) => {
                for c in a {
                    walk(c, set)
                }
            }
            _ => (),
        }
    }
    let mut ids = HashSet::new();
    walk(v, &mut ids);
    ids
}
fn safe_filters(v: &mut J, blocked: &HashSet<&str>) {
    if let Some(items) = v.as_array_mut() {
        items.retain(|c| !blocked.contains(c["col"].s()));
        for item in items {
            if let Some(n) = item.get_mut("filters") {
                safe_filters(n, blocked);
            }
        }
    }
}
pub fn safe_view(v: &mut J, blocked: &HashSet<&str>) {
    for k in ["filters", "sorts", "colors"] {
        if let Some(a) = v.get_mut(k) {
            safe_filters(a, blocked)
        }
    }
    for k in ["widths", "wrap", "calc"] {
        if let Some(map) = v.get_mut(k).and_then(J::as_object_mut) {
            map.retain(|i, _| !blocked.contains(i.as_str()));
        }
    }
    for k in ["hidden", "columnOrder"] {
        if let Some(a) = v.get_mut(k).and_then(J::as_array_mut) {
            a.retain(|i| !blocked.contains(i.s()));
        }
    }
    for k in [
        "group",
        "subGroup",
        "date",
        "freeze",
        "preview",
        "chartValue",
    ] {
        if blocked.contains(v[k].s()) {
            v.drop_key(k);
            if k == "chartValue" {
                v.drop_key("chartAgg");
            }
        }
    }
}
pub fn project_db(s: &Scope, mut d: J) -> Result<J> {
    let did = d["id"].s().to_string();
    let role = s.db_role(&did);
    need(role > 0)?;
    if role < FULL {
        d.drop_key("removed");
    }
    d["columns"]
        .list_mut()?
        .retain(|c| s.column(&did, c["id"].s()) > 0);
    for k in ["order", "templates"] {
        d[k].list_mut()?.retain(|x| s.role(x.s()) > 0);
    }
    if d["default"].yes() && s.role(d["default"].s()) == 0 {
        d.drop_key("default");
    }
    for c in d["columns"].list_mut()? {
        if c["target"].yes() && s.db_role(c["target"].s()) == 0 {
            c.drop_key("target");
            c.drop_key("mirror");
        }
        if s.u.public() && c["type"] == "person" {
            c["options"] = json!([]);
        }
    }
    Ok(d)
}
pub fn project_page(s: &Scope, p: J) -> Result<J> {
    project_checkpoint(s, p).map(|(page, _)| page)
}

// While doing the normal projection, notice any data that could look different
// to another writer. Use the very same reference parser for table cells and
// rich text. A parent is checked separately against the final visible page.
pub(crate) fn project_checkpoint(s: &Scope, mut p: J) -> Result<(J, bool)> {
    let conditional = std::cell::Cell::new(p["db"].yes() || p.get("comments").is_some());
    let role = s.role(p["id"].s());
    need(role > 0)?;
    if s.role(p["parent"].s()) == 0 {
        p["parent"] = J::Null;
    }
    if !s.can_write(p["id"].s()) {
        p["locked"] = true.into();
    }
    if role < FULL || s.u.public() {
        p.drop_key("comments");
    }
    if p["db"].yes() {
        let did = p["db"].s().to_owned();
        if s.db_role(&did) == 0 {
            p["props"] = json!({});
            p.drop_key("db");
            p.drop_key("num");
            p.drop_key("primaryProperties");
        } else {
            let cols = s.columns(&did)?;
            if map_strings(&p["primaryProperties"]).any(|k| s.column(&did, k) == 0) {
                p.drop_key("primaryProperties");
            }
            p["props"].map_mut()?.retain(|k, v| {
                let Some(c) = cols.get(k) else {
                    return false;
                };
                if s.column(&did, k) == 0
                    || c["type"] == "person" && s.u.public()
                    || crate::schema::blank_for_other_type(c["type"].s(), v)
                {
                    return false;
                }
                if c["type"] == "relation" {
                    if let Some(arr) = v.as_array_mut() {
                        arr.retain(|i| s.role(i.s()) > 0);
                    } else {
                        return false;
                    }
                }
                true
            });
        }
    }
    let blocks = p["blocks"].list_mut()?;
    blocks.retain(|b| match b["type"].s() {
        "database" => {
            conditional.set(true);
            s.db_role(b["db"].s()) > 0
        }
        "page" | "link" => {
            conditional.set(true);
            s.role(b["page"].s()) > 0
        }
        _ => true,
    });
    for b in blocks {
        refs::project(
            b,
            &|p| {
                conditional.set(true);
                s.role(p) > 0
            },
            s.u.public(),
        )?;
        if b["type"] == "database" && s.cat.rules.contains_key(b["db"].s()) {
            let did = b["db"].s();
            let cols = s.columns(did)?;
            let blocked = cols
                .keys()
                .filter(|k| s.column(did, k) == 0)
                .map(String::as_str)
                .collect::<HashSet<_>>();
            if !blocked.is_empty() {
                for v in b["views"].list_mut()? {
                    safe_view(v, &blocked);
                }
            }
        }
    }
    Ok((p, !conditional.get()))
}
pub fn project(s: &Scope, kind: &str, v: J) -> Result<J> {
    if kind == "pages" {
        project_page(s, v)
    } else {
        project_db(s, v)
    }
}
pub fn can_download(s: &Scope, asset: &str) -> Result<bool> {
    if !hex64(asset) {
        return Ok(false);
    }
    let mut q = s.db.prepare_cached("SELECT pid FROM refs WHERE asset=?")?;
    for pid in q.query_map([asset], |r| r.get::<_, String>(0))? {
        let pid = pid?;
        if s.role(&pid) > 0 && assets(&project_page(s, raw(s.db, "pages", &pid)?)?).contains(asset)
        {
            return Ok(true);
        }
    }
    if !s.u.public() {
        let mut q =
            s.db.prepare_cached("SELECT DISTINCT pid FROM version_refs WHERE asset=?")?;
        for pid in q.query_map([asset], |r| r.get::<_, String>(0))? {
            let pid = pid?;
            if s.role(&pid) == FULL && s.cat.pages[&pid].owner == s.u.id {
                return Ok(true);
            }
        }
    }
    found(
        s.db,
        "SELECT 1 FROM media WHERE user=? AND asset=? AND stamp>?",
        params![s.u.id, asset, now() - DAY],
    )
}
pub fn visible_layout(s: &Scope, mut layout: J) -> Result<J> {
    if !layout.yes() {
        return Ok(J::Null);
    }
    if let Some(rules) = layout.get_mut("collections").and_then(J::as_array_mut) {
        rules.retain(|r| {
            let parent = r["parent"].s();
            parent.is_empty() || s.role(parent) > 0 && !s.hidden(parent)
        });
    }
    for tab in layout["tabs"].list_mut()? {
        for group in ["shortcuts", "sections"] {
            tab[group].list_mut()?.retain(|k| {
                if k.s().starts_with("page:") || k.s().starts_with("view:") {
                    let pid = k.s().split(':').nth(1).unwrap_or("");
                    s.role(pid) > 0 && !s.hidden(pid)
                } else {
                    true
                }
            });
        }
        let keys = tab["sections"].clone();
        tab["options"]
            .map_mut()?
            .retain(|k, _| keys.items().iter().any(|v| v == k.as_str()));
    }
    Ok(layout)
}
pub fn details(s: &Scope, reg: &Registry) -> Result<J> {
    let mut data = json!({
    "user":s.u.info(),"people":crate::admin::directory(s)?,"spaces":crate::admin::groups(s)?,
    "inbox":crate::social::inbox(s)?,"upcoming":crate::social::upcoming(s)?,
    "upload":s.can_upload(),"public":s.u.public(),"canCreate":s.u.member(),
    "share":if s.u.public(){json!({"records":s.link["records"].yes(),"children":s.link["children"].yes()})}else{J::Null},
    "workspace":crate::workspaces::info(s.db,&s.site.id)?
    });
    if s.u.public() {
        let mut restricted: Vec<_> = s
            .cat
            .rules
            .iter()
            .filter(|(did, rule)| {
                rule["person"].yes() && rule["onlyAssigned"].yes() && s.db_role(did) >= CONTENT
            })
            .map(|(did, _)| did)
            .collect();
        restricted.sort_unstable();
        data["share"]["general"] = s.link["general"].yes().into();
        data["share"]["noCreate"] = json!(restricted);
    } else {
        data["notifyPrefs"] = crate::social::notify_prefs(&prefs(s.db, &s.u.id)?);
        data["workspaces"] = crate::workspaces::list(reg, s)?;
    }
    Ok(data)
}
fn visible_home(s: &Scope, settings: &J) -> J {
    // Storage order may put a record before the shared database page.
    let home = if s.u.public() {
        &s.link["pid"]
    } else {
        &settings["home"]
    };
    if s.role(home.s()) > 0 && !s.hidden(home.s()) {
        home.clone()
    } else {
        s.cat
            .pages
            .keys()
            .find(|k| s.role(k) > 0 && !s.hidden(k))
            .map_or(J::Null, |p| J::String(p.clone()))
    }
}

// A short, non-interactive first paint from the same authorization snapshot.
// Never return arbitrary block data, hidden references, properties or media.
pub fn opening(s: &Scope, target: &str) -> Result<Option<J>> {
    if s.u.public() {
        return Ok(None);
    }
    let home;
    let id = if target == "~home" {
        home = visible_home(s, &prefs(s.db, &s.u.id)?);
        home.s()
    } else {
        target
    };
    if !ident(id) || s.hidden(id) || s.role(id) == 0 {
        return Ok(None);
    }
    let Some(body) = maybe::<String>(
        s.db,
        "SELECT data FROM pages WHERE id=? AND length(CAST(data AS BLOB))<=262144",
        [id],
    )?
    else {
        return Ok(None);
    };
    let p = project_page(s, parse(&body)?)?;
    if p["template"].yes() || p["cover"].yes() {
        return Ok(None);
    }
    let mut lines = Vec::new();
    for b in p["blocks"].items().iter().take(6) {
        let kind = b["type"].s();
        if !matches!(
            kind,
            "text" | "h1" | "h2" | "h3" | "quote" | "bullet" | "todo" | "number"
        ) || b["depth"].n() > 0
        {
            break;
        }
        let plain: String = crate::rich::text_of(b["html"].s())
            .chars()
            .take(180)
            .collect();
        lines.push(json!([kind, plain]));
    }
    Ok(Some(
        json!({"id":id,"title":p["title"].s().chars().take(140).collect::<String>(),
        "icon":p["icon"].s().chars().take(16).collect::<String>(),"full":p["full"].yes(),"lines":lines}),
    ))
}

// Cold starts can defer the bodies of independent notes. Always send complete
// records, templates, structural links and database definitions in the first
// projection. Their contents influence other pages and the visible directory.
fn independent_body(page: &J) -> bool {
    !page["db"].yes()
        && !page["database"].yes()
        && !page["template"].yes()
        && !page["trash"].yes()
        && !page["blocks"].items().is_empty()
        && page["blocks"].items().iter().all(|b| {
            matches!(
                b["type"].s(),
                "text"
                    | "h1"
                    | "h2"
                    | "h3"
                    | "quote"
                    | "bullet"
                    | "number"
                    | "todo"
                    | "callout"
                    | "code"
                    | "divider"
                    | "toggle"
            ) && !b["media"].yes()
                && !b["db"].yes()
                && !b["page"].yes()
                && !b["html"].s().contains("data-ref")
                && !b["html"].s().contains("#/")
        })
}

// A new read transaction rechecks both the access epoch and each requested
// page clock. Never serve an old body just because the directory was visible.
pub fn page_bodies(s: &Scope, m: &J) -> Result<J> {
    let ids = m["pages"]
        .as_object()
        .ok_or_else(|| err(422, "页面列表格式不正确"))?;
    let search = m["action"] == "page-matches";
    // Search transmits clock pairs and small excerpts, never all bodies.
    need(!s.u.public() && !ids.is_empty() && ids.len() <= if search { 8192 } else { 2048 })?;
    if m["user"] != s.u.id || m["workspace"] != s.site.id || m["access"] != s.cat.epoch {
        return Err(err(409, "工作区已变化，请重新同步"));
    }
    let term = if search {
        Some(text(&m["query"], 512, false)?.to_lowercase())
    } else {
        None
    };
    let term = term.as_deref();
    let limit = if term.is_some() {
        16 * 1024 * 1024
    } else if m["prefetch"] == true {
        96 * 1024
    } else {
        4 * 1024 * 1024
    };
    let literal = term.filter(|q| {
        q.chars()
            .all(|c| c.is_ascii_digit() || matches!(c,'一'..='龿'|'㐀'..='䶿'))
    });
    let mut blocks = Map::new();
    let mut through = "";
    let mut size = 0;
    let mut st = s.db.prepare_cached("SELECT data FROM pages WHERE id=?")?;
    for (id, version) in ids {
        if !ident(id) || s.role(id) == 0 || s.cat.page_rev(id) != Some(version.n()) {
            return Err(err(409, "页面已变化，请重新同步"));
        }
        let body: String = st.query_row([id], |r| r.get(0))?;
        if term.is_none() && m["prefetch"] == true && body.len() > limit {
            continue;
        }
        if size > 0 && size + body.len() > limit {
            break;
        }
        size += body.len();
        let mut page = project_page(s, parse(&body)?)?;
        if !independent_body(&page) {
            return Err(err(409, "页面已变化，请重新同步"));
        }
        through = id;
        if let Some(term) = term {
            // An inline mark can split a continuous Han/digit phrase.
            // A raw candidate still requires an exact match on visible text.
            if let Some(needle) = literal {
                if !page["blocks"].items().iter().any(|b| {
                    b["cells"].yes()
                        || b["html"].s().contains('<')
                        || ["html", "caption", "name", "url"]
                            .iter()
                            .any(|key| b[*key].s().contains(needle))
                }) {
                    continue;
                }
            }
            if let Some(hit) = crate::page_search::hit(&page, term) {
                blocks.insert(id.clone(), hit);
            }
        } else {
            blocks.insert(id.clone(), page["blocks"].take());
        }
    }
    let mut result = json!({"user":s.u.id, "workspace":s.site.id, "access":s.cat.epoch});
    if term.is_some() {
        result["matches"] = J::Object(blocks);
        result["through"] = through.into();
    } else {
        result["blocks"] = J::Object(blocks);
    }
    Ok(result)
}

pub fn snapshot(s: &Scope, reg: &Registry, m: &J, mut extra: J) -> Result<Response> {
    let rev = s.cat.rev;
    let since = m["since"].n();
    let full = since <= 0 || m["access"] != s.cat.epoch || since > rev;
    let since = if full { 0 } else { since };
    let settings = prefs(s.db, &s.u.id)?;
    let home = visible_home(s, &settings);
    let priority = m["openPages"].items();
    let stage = full
        && m["action"] == "sync"
        && m["since"].is_null()
        && !s.u.public()
        && !priority.is_empty()
        && priority.len() <= 10
        && std::env::var("BOUNDLESS_STAGED_PAGES").as_deref() != Ok("0")
        && s.cat.pages.len() >= 1000
        && s.cat
            .pages
            .keys()
            .filter(|k| s.role(k) > 0)
            .take(1000)
            .count()
            == 1000;
    let mut deferred = Vec::new();
    let favorites = settings["favorites"]
        .items()
        .iter()
        .filter(|p| s.role(p.s()) > 0)
        .collect::<Vec<_>>();
    let name = if s.u.member() {
        crate::workspaces::display_name(s.db, &s.site.id)?
    } else {
        "星念笔记 · AstraNoema".into()
    };
    // Serialize each visible record while the read transaction is pinned. Never
    // materialize a second full document when a workspace has many rows.
    let mut doc = b"{\"doc\":".to_vec();
    serde_json::to_writer(
        &mut doc,
        &json!({"schema":1,"name":name,"home":home,"favorites":favorites}),
    )?;
    doc.pop();
    let mut versions = json!({"pages":{},"dbs":{}});
    let mut metadata = json!({"aiBlocked":{},"records":{},"pageLocks":{},"roles":{},"areas":{},"owners":{},"dbRoles":{},"rules":{},"schemaLocked":{},"readOnly":{}});
    if full {
        extra.merge(details(s, reg)?);
        if !s.u.public() {
            extra.merge(json!({"outgoing":{},"published":{}}));
        }
    }
    // A cached client checks this independent preference version only at
    // startup. Ordinary deltas and commits do not resend the sidebar.
    let stale_sidebar = m["sidebarVersion"]
        .as_i64()
        .is_some_and(|v| v != settings["sidebar"]["version"].n());
    if !s.u.public() && (full || stale_sidebar) {
        extra["sidebar"] = visible_layout(s, settings["sidebar"].clone())?;
    }
    let mut any = false;
    let mut rebuilds = crate::y_document::MAX_REBUILDS;
    for (kind, sql) in [
        ("pages", "SELECT data FROM pages WHERE id=?"),
        ("dbs", "SELECT data FROM dbs WHERE id=?"),
    ] {
        doc.extend_from_slice(format!(",\"{kind}\":{{").as_bytes());
        let mut first = true;
        let mut st = s.db.prepare_cached(sql)?;
        let page = kind == "pages";
        let iter: Box<dyn Iterator<Item = (&String, i64)> + '_> = if page {
            Box::new(s.cat.pages.keys().zip(s.cat.page_revs.iter().copied()))
        } else {
            Box::new(s.cat.dbs.iter().map(|(k, r)| (k, r.rev)))
        };
        for (key, last) in iter {
            if last <= since {
                continue;
            }
            let role = if page { s.role(key) } else { s.db_role(key) };
            if role == 0 {
                continue;
            }
            let body = st.query_row([key], |row| row.get::<_, String>(0))?;
            let original = parse(&body)?;
            // Save the actual lock before the read-only projection adds one.
            if page && original["locked"].yes() {
                metadata["pageLocks"][key] = true.into();
            }
            let mut item = project(s, kind, original)?;
            if stage
                && page
                && key != home.s()
                && !priority.iter().any(|id| id == key)
                && s.cat.pages[key].dbid.is_empty()
                && body.len() >= 192
                && independent_body(&item)
            {
                deferred.push(J::String(key.clone()));
                item["blocks"] = J::Array(Vec::new());
            }
            let update =
                if page && !full && !s.u.public() && m["yProtocol"] == 1 && dump(&item) == body {
                    crate::y_document::delta(s, key, last, since, &item, &mut rebuilds)?
                } else {
                    None
                };
            if let Some(update) = update {
                extra["yjs"][key] = update;
            } else {
                if !first {
                    doc.push(b',');
                }
                first = false;
                serde_json::to_writer(&mut doc, key)?;
                doc.push(b':');
                serde_json::to_writer(&mut doc, &item)?;
            }
            any = true;
            versions[kind][key] = J::from(last);
            if page {
                let row = &s.cat.pages[key];
                if full && !s.u.public() {
                    if s.outgoing.contains(key) {
                        extra["outgoing"][key] = true.into();
                    }
                    if let Some(t) = s.published.get(key) {
                        extra["published"][key] = J::from(*t);
                    }
                }
                if !s.u.public() && !s.cat.ai_private.is_empty() && !s.ai_ok(key) {
                    metadata["aiBlocked"][key] = true.into();
                }
                if !row.dbid.is_empty() {
                    metadata["records"][key] = true.into();
                }
                metadata["roles"][key] = J::from(role);
                metadata["areas"][key] = J::from(s.area(key));
                metadata["owners"][key] = J::from(row.owner == s.u.id);
            } else {
                metadata["dbRoles"][key] = J::from(role);
                if let Some(r) = s.cat.rules.get(key).filter(|_| role == FULL) {
                    metadata["rules"][key] = r.clone();
                }
                if s.u.public() || role < EDIT || role < FULL && s.cat.rules.contains_key(key) {
                    metadata["schemaLocked"][key] = true.into();
                }
                metadata["readOnly"][key] = J::Array(
                    item["columns"]
                        .items()
                        .iter()
                        .filter(|c| {
                            s.column(key, c["id"].s()) < CONTENT
                                || c["type"] == "person" && s.u.public()
                        })
                        .map(|c| c["id"].clone())
                        .collect(),
                );
            }
        }
        doc.push(b'}');
    }
    doc.push(b'}');
    if full || any {
        extra.merge(metadata);
    }
    extra.merge(json!({"rev":rev,"access":s.cat.epoch,"full":full}));
    // No access cursor is changed. The primary may describe the latest
    // uninterrupted directory-only interval to authenticated browser sync.
    if s.site.id.is_empty() && !s.u.sid.is_empty() && !s.u.public() && !s.u.sid.starts_with("api:")
    {
        let floor = registry_access_floor(s.db, s.cat.epoch)?;
        if floor < s.cat.epoch {
            extra["registryAccessFloor"] = floor.into();
        }
    }
    if !deferred.is_empty() {
        extra["deferredBodies"] = J::Array(deferred);
    }
    extra["versions"] = versions;
    // Write the metadata after the large document to avoid copying the
    // full workspace at peak memory usage.
    doc.push(b',');
    let tail = serde_json::to_vec(&extra)?;
    doc.extend_from_slice(&tail[1..]);
    Ok(([(header::CONTENT_TYPE, "application/json")], doc).into_response())
}
