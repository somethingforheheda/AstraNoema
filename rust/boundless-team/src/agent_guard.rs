//! Authority for built-in AI comes from a live browser session and the
//! sources attached to that run. This policy never consumes an MCP grant.
use crate::{
    auth,
    common::*,
    live,
    projection::{project_db, project_page},
    review,
    scope::Scope,
};

const STALE: &str = "权限已变化，请重新生成";
const SOURCE: &str = "所选来源已不可用于 AI，请重新选择";
const BLOCKED: &str = "修改超出所选范围";
const BLOCKS: &[&str] = &[
    "text", "h1", "h2", "h3", "bullet", "number", "todo", "quote",
];
const TOOLS: &[&str] = &[
    "create_page",
    "update_page",
    "append_markdown",
    "rewrite_page",
    "edit_block",
    "edit_blocks",
    "update_block",
    "update_table",
    "format_page",
    "link_database",
    "set_widget",
    "reorder_blocks",
    "replace_text",
    "create_database",
    "create_record",
    "update_record",
    "create_view",
    "add_property",
    "update_view",
    "trash_page",
];

pub fn writable(s: &Scope) -> Result<()> {
    need(!s.u.public() && !s.u.sid.starts_with("api:"))?;
    if let Some(data) = maybe::<String>(s.db, "SELECT data FROM ai_prefs WHERE user=?", [&s.u.id])?
    {
        ensure(
            parse(&data)?["approval"] != "readonly",
            403,
            "当前设置只允许代理读取",
        )?;
    }
    Ok(())
}

// Both model access and edits must respect the current runner and grantor.
fn agent_settings(s: &Scope, k: &str) -> Result<(J, J)> {
    need(s.u.member() && ident(k))?;
    let row = one(
        s.db,
        "SELECT a.user,a.settings,a.updated FROM agents a JOIN users u ON u.id=a.user
        WHERE a.id=? AND u.disabled=0 AND u.kind IN ('owner','admin','member')",
        [k],
    )?
    .ok_or_else(denied)?;
    let cfg = parse(row["settings"].s())?;
    let owner = row["user"] == s.u.id;
    need(owner || map_strings(&cfg["members"]).any(|id| id == s.u.id))?;
    Ok((row, cfg))
}

fn fixed_sources<'a>(
    s: &Scope,
    row: &J,
    cfg: &'a J,
) -> Result<(HashSet<&'a str>, HashSet<&'a str>)> {
    let owner = row["user"] == s.u.id;
    let grantor = if owner {
        None
    } else {
        Some(s.for_user(auth::account(s.db, row["user"].s())?)?)
    };
    let grantor_scope = grantor.as_ref().unwrap_or(s);
    let allowed =
        |pid: &str| s.ai_ok(pid) && grantor_scope.ai_ok(pid) && grantor_scope.role(pid) == FULL;
    let fixed_pages: HashSet<&str> = map_strings(&cfg["pages"]).filter(|p| allowed(p)).collect();
    let fixed_dbs: HashSet<&str> = map_strings(&cfg["dbs"])
        .filter(|d| s.db_role(d) > 0 && s.cat.dbs.get(*d).is_some_and(|db| allowed(&db.page)))
        .collect();
    Ok((fixed_pages, fixed_dbs))
}

fn request_dbs(r: &J) -> &J {
    if r["blockIds"].yes() || r["layoutOnly"].yes() {
        &r["explicitDbs"]
    } else {
        &r["dbs"]
    }
}

pub(super) fn run_agent_access(s: &Scope, r: &J) -> Result<()> {
    if !r["agent"].yes() {
        return Ok(());
    }
    let (row, cfg) = agent_settings(s, r["agent"].s())?;
    if !cfg["fixed"].yes() {
        return Ok(());
    }
    need(r["mode"] == "agent")?;
    let (fixed_pages, fixed_dbs) = fixed_sources(s, &row, &cfg)?;
    let permits = |pid: &str| {
        ident(pid)
            && s.ai_ok(pid)
            && (fixed_pages.contains(pid)
                || s.cat
                    .pages
                    .get(pid)
                    .is_some_and(|p| fixed_dbs.contains(p.dbid.as_str())))
    };
    let tables = request_dbs(r);
    ensure(
        map_strings(&r["pages"]).all(permits)
            && map_strings(tables).all(|d| ident(d) && fixed_dbs.contains(d))
            && (!r["wholePage"].yes() || permits(r["wholePage"].s()))
            && (!r["originPage"].yes() || permits(r["originPage"].s())),
        403,
        "所选来源不在此代理的授权范围内",
    )
}

fn agent(s: &Scope, b: &J) -> Result<()> {
    if b.is_null() {
        return Ok(());
    }
    need(b["automatic"] == false)?;
    let (row, cfg) = agent_settings(s, b["id"].s())?;
    let owner = row["user"] == s.u.id;
    let version = cfg
        .get("version")
        .cloned()
        .unwrap_or_else(|| row["updated"].n().to_string().into());
    let fixed = cfg["fixed"].yes();
    let editors = cfg
        .get("editors")
        .unwrap_or(if fixed { &J::Null } else { &cfg["members"] });
    ensure(
        b["version"] == version
            && fixed == b["fixed"].yes()
            && cfg["allowEdits"] != false
            && (owner || map_strings(editors).any(|id| id == s.u.id)),
        409,
        "代理或来源授权已变化，请重新选择",
    )?;
    if fixed {
        let (pages, dbs) = fixed_sources(s, &row, &cfg)?;
        ensure(
            map_strings(&b["pages"]).all(|p| pages.contains(p))
                && map_strings(&b["dbs"]).all(|d| dbs.contains(d)),
            409,
            STALE,
        )?;
    }
    Ok(())
}

fn guest(s: &Scope, d: &J) -> Result<()> {
    if s.u.member() {
        return Ok(());
    }
    let target = d["whole"].s();
    let delta = &d["message"]["delta"];
    let dbs = delta["dbs"].entries();
    ensure(
        s.u.kind == "guest"
            && s.can_write(target)
            && s.ai_ok(target)
            && d["ops"].items().iter().all(|op| op["tool"] != "trash_page")
            && dbs.values().all(|db| db["page"] == target)
            && delta["pages"]
                .entries()
                .iter()
                .all(|(id, p)| id == target || dbs.contains_key(p["db"].s())),
        403,
        "只能确认当前可编辑页的修改",
    )
}

pub fn sources(s: &Scope, r: &J) -> Result<()> {
    for k in ["originPage", "wholePage"] {
        if r[k].yes() {
            ensure(s.ai_ok(r[k].s()), 403, SOURCE)?;
        }
    }
    ensure(map_strings(&r["pages"]).all(|p| s.ai_ok(p)), 403, SOURCE)?;
    let tables = request_dbs(r);
    ensure(
        map_strings(tables)
            .all(|did| s.db_role(did) > 0 && s.cat.dbs.get(did).is_some_and(|d| s.ai_ok(&d.page))),
        403,
        SOURCE,
    )
}

// Count the unselected blocks before each selected run. Existing selected
// blocks may move within that run. New ones can only occupy the same slots.
fn in_selection(before: &[J], after: &[J], ids: &HashSet<&str>) -> bool {
    let mut fixed = Vec::new();
    let mut positions = HashMap::new();
    let mut editable = HashSet::new();
    for block in before {
        let id = block["id"].s();
        if ids.contains(id) {
            positions.insert(id, fixed.len());
            editable.insert(fixed.len());
        } else {
            fixed.push(block);
        }
    }
    if positions.len() != ids.len() {
        return false;
    }
    let mut slot = 0;
    let neighbors = fixed.iter().map(|b| b["id"].s()).collect::<HashSet<_>>();
    for block in after {
        let id = block["id"].s();
        if neighbors.contains(id) {
            if fixed.get(slot).copied() != Some(block) {
                return false;
            }
            slot += 1;
        } else if !editable.contains(&slot) || positions.get(id).is_some_and(|p| *p != slot) {
            return false;
        }
    }
    slot == fixed.len()
}

fn selection(s: &Scope, r: &J, msg: &J) -> Result<()> {
    let ids = string_set(&r["blockIds"]);
    if ids.is_empty() {
        return Ok(());
    }
    let pid = r["wholePage"].s();
    let delta = &msg["delta"];
    let new = &delta["pages"][pid];
    ensure(
        delta["pages"].entries().len() == 1 && !delta["dbs"].yes() && new.is_object(),
        403,
        BLOCKED,
    )?;
    let old = project_page(s, raw(s.db, "pages", pid)?)?;
    ensure(
        only_blocks(&old, new) && in_selection(old["blocks"].items(), new["blocks"].items(), &ids),
        403,
        BLOCKED,
    )
}

// A database-only grant includes its source views, but never exposes the
// rest of the host page to the agent. Record edits may bump its timestamp.
fn source_views_only(before: &J, after: &J, dbs: &HashSet<&str>) -> bool {
    let old = before["blocks"].items();
    let new = after["blocks"].items();
    only_blocks(before, after)
        && old.len() == new.len()
        && old.iter().zip(new).all(|(a, b)| {
            a == b
                || (a["type"] == "database"
                    && !a["linked"].yes()
                    && dbs.contains(a["db"].s())
                    && changed_keys(a, b).iter().all(|k| *k == "views"))
        })
}

fn attached(s: &Scope, r: &J, d: &J) -> Result<()> {
    let whole = r["wholePage"].s();
    let pages = string_set(&r["pages"]);
    let dbs = if r["blockIds"].yes() || r["layoutOnly"].yes() {
        string_set(&r["explicitDbs"])
    } else {
        string_set(&r["dbs"])
    };
    let roots = dbs
        .iter()
        .filter_map(|d| s.cat.dbs.get(*d).map(|row| row.page.as_str()))
        .collect::<HashSet<_>>();
    let parent = s
        .cat
        .pages
        .get(whole)
        .and_then(|p| s.cat.dbs.get(&p.dbid))
        .map(|d| d.page.as_str());
    let binding = &d["agent_binding"];
    let fixed = binding["fixed"].yes();
    ensure(
        d.get("whole").is_some()
            && whole == d["whole"].s()
            && (whole.is_empty() || pages.contains(whole))
            && binding["id"].s() == r["agent"].s(),
        403,
        BLOCKED,
    )?;
    if fixed {
        let fixed_pages = string_set(&binding["pages"]);
        let fixed_dbs = string_set(&binding["dbs"]);
        need(
            dbs.is_subset(&fixed_dbs)
                && pages.iter().all(|p| {
                    fixed_pages.contains(p)
                        || s.cat
                            .pages
                            .get(*p)
                            .is_some_and(|v| fixed_dbs.contains(v.dbid.as_str()))
                }),
        )?;
    }
    let msg = &d["message"];
    let delta = &msg["delta"];
    let versions = &msg["versions"];
    let allows_content = |pid: &str| {
        pages.contains(pid)
            || s.cat
                .pages
                .get(pid)
                .is_some_and(|p| dbs.contains(p.dbid.as_str()))
    };
    let allows_page = |pid: &str| allows_content(pid) || roots.contains(pid);
    for pid in versions["pages"].entries().keys() {
        ensure(
            allows_page(pid) || parent == Some(pid.as_str()) && delta["pages"].get(pid).is_none(),
            403,
            BLOCKED,
        )?;
    }
    for k in versions["dbs"].entries().keys() {
        ensure(dbs.contains(k.as_str()), 403, BLOCKED)?;
    }
    for (pid, p) in delta["pages"].entries() {
        if let Some(previous) = s.cat.pages.get(pid) {
            if roots.contains(pid.as_str()) && !allows_content(pid) {
                let old = project_page(s, raw(s.db, "pages", pid)?)?;
                ensure(source_views_only(&old, p, &dbs), 403, BLOCKED)?;
            }
            let expected_parent = if s.role(&previous.parent) > 0 {
                previous.parent.as_str()
            } else {
                ""
            };
            let expected_db = if s.db_role(&previous.dbid) > 0 {
                previous.dbid.as_str()
            } else {
                ""
            };
            let parent = p["parent"].s();
            let same_db_parent = !expected_db.is_empty()
                && dbs.contains(expected_db)
                && (s
                    .cat
                    .dbs
                    .get(expected_db)
                    .is_some_and(|d| d.page == parent && s.role(parent) > 0)
                    || s.cat
                        .pages
                        .get(parent)
                        .is_some_and(|r| r.dbid == expected_db && s.ai_ok(parent))
                    || (!s.cat.pages.contains_key(parent)
                        && delta["pages"][parent]["db"] == expected_db));
            ensure(
                allows_page(pid)
                    && p["db"].s() == expected_db
                    && (parent == expected_parent || same_db_parent),
                403,
                BLOCKED,
            )?;
        } else {
            let par = p["parent"].s();
            let db = p["db"].s();
            let valid_parent = |id: &str| {
                allows_content(id)
                    || (!s.cat.pages.contains_key(id) && delta["pages"].get(id).is_some())
            };
            ensure(
                (!fixed && par.is_empty()
                    || valid_parent(par)
                    || !db.is_empty() && dbs.contains(db))
                    && (db.is_empty() || dbs.contains(db) || delta["dbs"].get(db).is_some()),
                403,
                BLOCKED,
            )?;
        }
    }
    for (k, db) in delta["dbs"].entries() {
        if s.cat.dbs.contains_key(k) {
            ensure(dbs.contains(k.as_str()), 403, BLOCKED)?;
        } else {
            let pid = db["page"].s();
            ensure(
                pages.contains(pid)
                    || s.cat
                        .pages
                        .get(pid)
                        .is_some_and(|p| dbs.contains(p.dbid.as_str()) && s.ai_ok(pid))
                    || (!s.cat.pages.contains_key(pid) && delta["pages"].get(pid).is_some()),
                403,
                BLOCKED,
            )?;
        }
    }
    if r["layoutOnly"].yes() {
        ensure(
            d["ops"]
                .items()
                .iter()
                .all(|op| matches!(op["tool"].s(), "format_page" | "reorder_blocks")),
            403,
            BLOCKED,
        )?;
    }
    selection(s, r, msg)
}

/// Validate generation and confirmation from the committed catalog, including
/// unchanged dependencies and the account's current AI policy.
pub fn check(s: &Scope, d: &mut J, request: Option<&J>) -> Result<()> {
    writable(s)?;
    ensure(d["access"] == s.cat.epoch, 409, STALE)?;
    agent(s, &d["agent_binding"])?;
    guest(s, d)?;
    let msg = &mut d["message"];
    need(
        ensure_keys(msg, &["label", "versions", "delta"])
            && ensure_keys(&msg["delta"], &["pages", "dbs"])
            && ensure_keys(&msg["versions"], &["pages", "dbs"]),
    )?;
    for kind in ["pages", "dbs"] {
        let versions = &msg["versions"][kind];
        need(versions.is_object() && msg["delta"].get(kind).is_none_or(J::is_object))?;
        for (k, v) in msg["delta"][kind].entries() {
            need(
                ident(k)
                    && v["id"] == *k
                    && (review::revision(s, kind, k).is_some() == versions.get(k).is_some()),
            )?;
        }
        for key in versions.entries().keys() {
            let readable = if kind == "pages" {
                s.ai_ok(key)
            } else {
                s.db_role(key) > 0 && s.cat.dbs.get(key).is_some_and(|db| s.ai_ok(&db.page))
            };
            ensure(readable, 409, SOURCE)?;
        }
    }
    live::rebase(s, msg)?;
    ensure(
        (1..=32).contains(&d["ops"].items().len())
            && d["ops"]
                .items()
                .iter()
                .all(|op| TOOLS.contains(&op["tool"].s())),
        422,
        "提案操作无效",
    )?;
    if let Some(r) = request {
        need(
            r["mode"] == "agent"
                && !r["readonly"].yes()
                && r["approval"] != "readonly"
                && !r["research"].yes()
                && !r["search"].yes(),
        )?;
        need(!r["wholePage"].yes() || s.can_write(r["wholePage"].s()))?;
        sources(s, r)?;
        attached(s, r, d)?;
    }
    for (key, ids) in d["removed"].entries() {
        review::unreferenced(s, key, &string_set(ids))?;
    }
    let audience = review::exposure(s, &d["message"]["delta"])?;
    if request.is_some() {
        d["audience"] = audience.into();
    } else if d.get("audience").is_none() {
        ensure(audience == "private", 409, "共享范围已变化，请重新预览")?;
        d["audience"] = audience.into();
    } else {
        ensure(d["audience"] == audience, 409, "共享范围已变化，请重新预览")?;
    }
    Ok(())
}

fn only_blocks(p: &J, other: &J) -> bool {
    changed_keys(p, other)
        .iter()
        .all(|k| matches!(*k, "blocks" | "updated"))
}

fn plain_addition(before: &J, after: &J) -> bool {
    let mut old = before["blocks"].items();
    if crate::tool_write::empty_page(old) {
        old = &[];
    }
    let Some(inserted) = after["blocks"].items().strip_prefix(old) else {
        return false;
    };
    (1..=32).contains(&inserted.len())
        && inserted.iter().all(|b| {
            (BLOCKS.contains(&b["type"].s()) || b["type"] == "divider")
                && !b["html"].s().to_ascii_lowercase().contains("<a ")
        })
}

pub fn rememberable(s: &Scope, d: &J) -> Result<bool> {
    let pid = d["rememberPage"].s();
    Ok(d.get("whole").is_none_or(|w| *w == pid) && text_change(s, d, pid)?)
}

fn text_change(s: &Scope, d: &J, pid: &str) -> Result<bool> {
    let edits = &d["message"]["delta"];
    if !s.u.member()
        || !ident(pid)
        || d["agent_binding"].yes()
        || d["ops"].items().len() != 1
        || edits["dbs"].yes()
        || edits["pages"].entries().len() != 1
        || !s.can_write(pid)
        || !s.ai_ok(pid)
        || !edits["pages"][pid].is_object()
    {
        return Ok(false);
    }
    let op = &d["ops"][0];
    let args = &op["arguments"];
    let before = project_page(s, raw(s.db, "pages", pid)?)?;
    let after = &edits["pages"][pid];
    if op["target"] != pid
        || ["db", "database", "locked", "trash"]
            .iter()
            .any(|k| before[*k].yes())
        || !only_blocks(&before, after)
    {
        return Ok(false);
    }
    if op["tool"] == "append_markdown" {
        return Ok(!args["after_block_id"].yes() && plain_addition(&before, after));
    }
    let a = before["blocks"].items();
    let b = after["blocks"].items();
    if !matches!(op["tool"].s(), "edit_block" | "replace_text")
        || args["all"].yes()
        || op.get("matches").is_some_and(|n| *n != 1)
        || a.len() != b.len()
        || (args["text"].s().trim().is_empty() && args["new"].s().trim().is_empty())
    {
        return Ok(false);
    }
    let mut changed = a.iter().zip(b).filter(|(old, new)| old != new);
    let Some((old, new)) = changed.next() else {
        return Ok(false);
    };
    Ok(changed.next().is_none()
        && (BLOCKS.contains(&old["type"].s()) || old["type"] == "callout")
        && changed_keys(old, new).iter().all(|k| *k == "html")
        && [old, new]
            .iter()
            .all(|v| !v["html"].s().to_ascii_lowercase().contains("<a ")))
}

// The source list includes descendants made available for reading. Only
// the current page and explicitly attached pages are eligible write targets.
pub fn chat_target(s: &Scope, r: &J, d: &J) -> Result<bool> {
    let pid = d["chatTarget"].s();
    if !ident(pid)
        || !s.u.member()
        || r["approval"] != "review"
        || r["remember"] != true
        || r["blockIds"].yes()
        || r["agent"].yes()
        || d["agent_binding"].yes()
        || d["ops"].items().len() != 1
        || !map_strings(&r["pages"]).any(|id| id == pid)
        || (r["wholePage"] != pid && !map_strings(&r["explicitPages"]).any(|id| id == pid))
        || !s.can_write(pid)
        || !s.ai_ok(pid)
    {
        return Ok(false);
    }
    let op = &d["ops"][0];
    if op["tool"] != "create_page" {
        return text_change(s, d, pid);
    }
    let delta = &d["message"]["delta"];
    let target = op["target"].s();
    let child = &delta["pages"][target];
    if op["arguments"]["parent_id"] != pid
        || delta["dbs"].yes()
        || !ident(target)
        || s.cat.pages.contains_key(target)
        || child["parent"] != pid
        || ["db", "database", "trash", "locked", "template"]
            .iter()
            .any(|key| child[*key].yes())
        || child["blocks"].items().iter().any(|b| {
            !BLOCKS.contains(&b["type"].s())
                && !matches!(
                    b["type"].s(),
                    "divider" | "code" | "callout" | "toggle" | "table"
                )
        })
    {
        return Ok(false);
    }
    parent_append(s, &delta["pages"], pid, target)
}

pub fn chat_consent(s: &Scope, r: &J) -> Result<bool> {
    Ok(ident(r["chat"].s())
        && ident(r["chatGrant"].s())
        && found(
            s.db,
            "SELECT 1 FROM ai_chat_consent a JOIN chats c ON c.id=a.chat AND c.user=a.user
         WHERE a.user=? AND a.chat=? AND a.revision=?",
            params![s.u.id, r["chat"].s(), r["chatGrant"].s()],
        )?)
}

pub fn consent(s: &Scope, chat: &str, d: &J) -> Result<bool> {
    let pid = d["rememberPage"].s();
    Ok(ident(chat)
        && rememberable(s, d)?
        && found(
            s.db,
            "SELECT 1 FROM ai_page_consent a JOIN chats c ON c.user=a.user AND c.id=a.chat
        WHERE a.user=? AND a.chat=? AND a.pid=? AND a.access=? AND a.audience=?",
            params![s.u.id, chat, pid, s.cat.epoch, d["audience"].s()],
        )?)
}

fn private(s: &Scope, r: &J, d: &J) -> Result<bool> {
    if d["audience"] != "private" {
        return Ok(false);
    }
    let mut visited = HashSet::new();
    let mut todo = map_strings(&r["pages"])
        .chain(std::iter::once(r["originPage"].s()))
        .chain(
            d["message"]["versions"]["pages"]
                .entries()
                .keys()
                .map(String::as_str),
        )
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>();
    for did in map_strings(&r["dbs"]) {
        let Some(db) = s.cat.dbs.get(did) else {
            return Ok(false);
        };
        todo.push(&db.page);
        let visible = project_db(s, raw(s.db, "dbs", did)?)?;
        for id in map_strings(&visible["order"]) {
            if s.ai_ok(id) {
                let Some((key, _)) = s.cat.pages.get_key_value(id) else {
                    return Ok(false);
                };
                todo.push(key);
            }
        }
    }
    while let Some(pid) = todo.pop() {
        if !visited.insert(pid) {
            continue;
        }
        let Some(p) = s.cat.pages.get(pid) else {
            return Ok(false);
        };
        if !s.ai_ok(pid)
            || s.role(pid) != FULL
            || p.owner != s.u.id
            || p.trash
            || !p.space.is_empty()
            || s.cat.rules.contains_key(&p.dbid)
        {
            return Ok(false);
        }
        if !p.parent.is_empty() {
            todo.push(&p.parent)
        }
    }
    if !visited.is_empty() {
        let mut q=s.db.prepare("SELECT pid FROM acl UNION ALL SELECT pid FROM access_links WHERE expires>? UNION ALL SELECT pid FROM invites WHERE expires>?")?;
        let mut rows = q.query([now(), now()])?;
        while let Some(row) = rows.next()? {
            if visited.contains(row.get::<_, String>(0)?.as_str()) {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

fn new_record(s: &Scope, d: &J, op: &J, target: &str) -> Result<bool> {
    let did = op["arguments"]["database_id"].s();
    let delta = &d["message"]["delta"];
    let table = &delta["dbs"][did];
    let row = &delta["pages"][target];
    if s.cat.rules.contains_key(did)
        || !s.cat.dbs.contains_key(did)
        || delta["dbs"].entries().len() != 1
        || row["db"] != did
        || s.cat.pages.contains_key(target)
        || op["record"] != target
        || row["trash"].yes()
    {
        return Ok(false);
    }
    let old = project_db(s, raw(s.db, "dbs", did)?)?;
    let host = old["page"].s();
    // Inserting a row also touches the host's last-edited timestamp.
    // Allow that one side effect, never any other host content.
    for (pid, page) in delta["pages"].entries() {
        if pid == target {
            continue;
        }
        if pid != host
            || changed_keys(&project_page(s, raw(s.db, "pages", host)?)?, page)
                .iter()
                .any(|k| *k != "updated")
        {
            return Ok(false);
        }
    }
    if row["parent"] != host
        || table["seq"].as_i64() != old["seq"].n().checked_add(1)
        || row["num"] != table["seq"]
    {
        return Ok(false);
    }
    let order = table["order"].items();
    Ok(changed_keys(&old, table)
        .iter()
        .all(|k| matches!(*k, "order" | "seq" | "updated"))
        && old["columns"].items().iter().all(|c| {
            matches!(
                c["type"].s(),
                "title" | "text" | "number" | "check" | "date" | "select" | "multi" | "status"
            )
        })
        && order
            .split_last()
            .is_some_and(|(last, head)| *last == target && head == old["order"].items())
        && plain_addition(&J::Null, row))
}

// Worker classification may require a human. Only the HTTP request can opt
// into automatic handling and only narrowly checked deltas can qualify.
pub fn automatic(s: &Scope, r: &J, d: &J, decision: &str) -> Result<bool> {
    let chat = decision == "chat";
    if !s.u.member()
        || !matches!(decision, "review" | "page" | "chat")
        || r["approval"] != if chat { "review" } else { decision }
        || d["ops"].items().len() != 1
        || [
            "images",
            "skill",
            "selected",
            "agent",
            "layoutOnly",
            "research",
        ]
        .iter()
        .any(|k| r[*k].yes())
    {
        return Ok(false);
    }
    let op = &d["ops"][0];
    let args = &op["arguments"];
    let serialized = dump(args).to_ascii_lowercase();
    if (!chat && serialized.chars().count() > 5000)
        || args["after_block_id"].yes()
        || args["parent_record_id"].yes()
        || [
            "http:", "https:", "://", "www.", "mailto:", "](", "<", "data:",
        ]
        .iter()
        .any(|x| serialized.contains(x))
    {
        return Ok(false);
    }
    let target = op["target"].s();
    if chat {
        return Ok(ident(r["runId"].s())
            && !r["prompt"].s().trim().is_empty()
            && !r["readonly"].yes()
            && !r["search"].yes()
            && chat_target(s, r, d)?
            && chat_consent(s, r)?);
    }
    if decision == "page" {
        return Ok(r["remember"].yes()
            && ident(r["runId"].s())
            && d["rememberPage"] == target
            && target == r["wholePage"].s()
            && (!r["originPage"].yes() || r["originPage"] == target)
            && map_strings(&r["pages"]).any(|id| id == target)
            && consent(s, r["chat"].s(), d)?);
    }
    if r["chatGrant"].yes() || !private(s, r, d)? {
        return Ok(false);
    }
    let delta = &d["message"]["delta"];
    let pages = &delta["pages"];
    let after = &pages[target];
    if !ident(target) || !after.is_object() {
        return Ok(false);
    }
    if op["tool"] == "create_record" {
        return new_record(s, d, op, target);
    }
    if delta["dbs"].yes() || after["trash"].yes() || after["database"].yes() || after["db"].yes() {
        return Ok(false);
    }
    if op["tool"] == "append_markdown" {
        if pages.entries().len() != 1
            || !s.can_write(target)
            || (d["whole"].yes() && d["whole"] != target)
        {
            return Ok(false);
        }
        let old = project_page(s, raw(s.db, "pages", target)?)?;
        return Ok(only_blocks(&old, after) && plain_addition(&old, after));
    }
    if op["tool"] != "create_page"
        || s.cat.pages.contains_key(target)
        || !plain_addition(&J::Null, after)
    {
        return Ok(false);
    }
    let parent = args["parent_id"].s();
    if after["parent"].s() != parent {
        return Ok(false);
    }
    if parent.is_empty() {
        return Ok(pages.entries().len() == 1);
    }
    parent_append(s, pages, parent, target)
}

fn parent_append(s: &Scope, pages: &J, parent: &str, target: &str) -> Result<bool> {
    if pages.entries().len() != 2 || !s.can_write(parent) {
        return Ok(false);
    }
    let old = project_page(s, raw(s.db, "pages", parent)?)?;
    let linked = &pages[parent];
    Ok(!old["db"].yes()
        && !old["database"].yes()
        && !old["locked"].yes()
        && !old["trash"].yes()
        && only_blocks(&old, linked)
        && linked["blocks"]
            .items()
            .split_last()
            .is_some_and(|(last, prev)| {
                let original = old["blocks"].items();
                (prev == original || (prev.is_empty() && crate::tool_write::empty_page(original)))
                    && last["type"] == "page"
                    && last["page"] == target
            }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selection_allows_insertions_in_selected_runs_only() {
        let blocks = |ids: &str| {
            ids.chars()
                .map(|id| json!({"id":id.to_string()}))
                .collect::<Vec<_>>()
        };
        let selected = HashSet::from(["b", "c", "e"]);
        let doc = blocks("abcdef");
        for ids in ["abcxdef", "acbdxef", "axdf", "adf"] {
            assert!(in_selection(&doc, &blocks(ids), &selected), "{ids}");
        }
        for ids in ["xabcdef", "abcdefx", "abedcf", "bf", "acdefb"] {
            assert!(!in_selection(&doc, &blocks(ids), &selected), "{ids}");
        }
        let mut edited = blocks("abcdef");
        edited[3]["html"] = "other text".into();
        assert!(!in_selection(&doc, &edited, &selected));
        assert!(!in_selection(
            &doc,
            &blocks("abcdef"),
            &HashSet::from(["gone"])
        ));
    }

    #[test]
    fn database_grant_only_allows_its_own_source_views() {
        let doc = json!({"title":"Host","blocks":[
            {"id":"a","type":"text","html":"Body"},
            {"id":"b","type":"database","db":"d","views":[]},
            {"id":"c","type":"database","db":"d","linked":true,"views":[]},
            {"id":"e","type":"database","db":"another","views":[]}
        ]});
        let allowed = HashSet::from(["d"]);
        let mut change = doc.clone();
        change["updated"] = 123.into();
        assert!(source_views_only(&doc, &change, &allowed));
        change["blocks"][1]["views"] = json!([{"id":"new"}]);
        assert!(source_views_only(&doc, &change, &allowed));
        for index in [0, 2, 3] {
            let mut extra = change.clone();
            extra["blocks"][index]["views"] = json!([{"id":"v2"}]);
            assert!(!source_views_only(&doc, &extra, &allowed));
        }
        change["blocks"][0]["html"] = "unrelated".into();
        assert!(!source_views_only(&doc, &change, &allowed));
        change["blocks"] = json!([]);
        assert!(!source_views_only(&doc, &change, &allowed));
    }
}
