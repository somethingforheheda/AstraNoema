use crate::{auth::account, common::*, scope::Scope, site::Registry, workspaces};
use flate2::{write::ZlibEncoder, Compression};
use std::io::Write;
fn png(pixels: &J) -> Result<Vec<u8>> {
    const N: usize = 192;
    const SIZE: usize = N * N * 3;
    ensure(pixels.s().len() == SIZE * 4 / 3, 422, "请重新选择图片")?;
    let body = B64
        .decode(pixels.s())
        .map_err(|_| err(422, "头像像素不完整"))?;
    ensure(body.len() == SIZE, 422, "头像像素不完整")?;
    let mut payload = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut chunk = |kind: &[u8], data: &[u8]| {
        payload.extend_from_slice(&(data.len() as u32).to_be_bytes());
        let offset = payload.len();
        payload.extend_from_slice(kind);
        payload.extend_from_slice(data);
        payload.extend_from_slice(&crc32fast::hash(&payload[offset..]).to_be_bytes());
    };
    chunk(b"IHDR", &[0, 0, 0, 192, 0, 0, 0, 192, 8, 2, 0, 0, 0]);
    let mut z = ZlibEncoder::new(vec![], Compression::default());
    for row in body.chunks_exact(3 * N) {
        z.write_all(&[0])?;
        z.write_all(row)?;
    }
    chunk(b"IDAT", &z.finish()?);
    chunk(b"IEND", &[]);
    Ok(payload)
}
pub fn portrait(reg: &Registry, s: &Scope, cmd: &str, m: &J) -> Result<J> {
    let db = s.db;
    let u = &s.u;
    need(!u.public() && !u.sid.starts_with("api:"))?;
    let choice = &m["portrait"];
    if cmd == "portrait-photo" {
        let other = m["user"].s();
        need(ident(other) && choice.is_string())?;
        let target = account(db, other)?;
        need(
            !target.public() && *choice == target.portrait && target.portrait.starts_with("photo:"),
        )?;
        if u.id != other && !u.admin() && !(u.member() && target.member()) {
            let pid = m["page"].s();
            need(ident(pid) && s.role(pid) > 0 && s.for_user(target)?.role(pid) > 0)?;
        }
        let img = maybe::<Vec<u8>>(
            db,
            "SELECT png FROM portrait_images WHERE user=? AND version=?",
            [other, choice.s()],
        )?
        .ok_or_else(|| err(404, "头像已更新"))?;
        return Ok(json!({"png":B64.encode(img)}));
    }
    need(!m["user"].yes())?;
    ensure(
        m["previous"] == u.portrait,
        409,
        "头像已经在其他设备更新，请重新打开设置",
    )?;
    ensure(
        choice.is_string() && choice.s().chars().count() <= 20,
        422,
        "头像格式不正确",
    )?;
    let data = if choice == "photo" {
        let img = png(&m["pixels"])?;
        let key = format!("photo:{}", uid());
        db.execute(
            "INSERT OR REPLACE INTO portrait_images VALUES(?,?,?)",
            params![u.id, key, img],
        )?;
        key
    } else {
        static RECIPE: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"^[a-d]1:[0-3][0-5][0-9ab][0-7][0-3][0-4][0-4][0-5][0-4][0-8][0-9ab][01]$")
                .unwrap()
        });
        ensure(
            (choice.s().is_empty() || RECIPE.is_match(choice.s())) && m.get("pixels").is_none(),
            422,
            "请使用内置头像或上传照片",
        )?;
        if u.portrait.starts_with("photo:") {
            db.execute("DELETE FROM portrait_images WHERE user=?", [&u.id])?;
        }
        choice.s().to_owned()
    };
    let mut p = prefs(db, &u.id)?;
    if !data.is_empty() {
        p["portrait"] = data.clone().into();
    } else {
        p.drop_key("portrait");
    }
    set_prefs(db, &u.id, &p)?;
    audit(db, &u.id, "portrait-save", &u.id)?;
    workspaces::sync_account(reg, s.site, db, u, cmd, None)?;
    Ok(json!({"portrait":data}))
}
const SHORTCUTS: &[&str] = &[
    "add",
    "database",
    "chat",
    "history",
    "meeting",
    "agent",
    "library",
    "home",
    "remind",
    "favorites",
    "templates",
];
const SECTIONS: &[&str] = &[
    "recent", "favorite", "shared", "private", "spaces", "chats", "agents", "upcoming", "meetings",
];
fn collections(s: &Scope, rules: &J) -> Result<J> {
    const BAD: &str = "动态集合设置无效";
    ensure(rules.is_array() && rules.items().len() <= 32, 422, BAD)?;
    let mut ids = HashSet::new();
    let mut clean = Vec::new();
    for r in rules.items() {
        let id = r["id"].s();
        let name = text(&r["name"], 48, false)?.trim();
        let term = text(&r["term"], 128, true)?.trim();
        let scope = r["scope"].s();
        let files = r["files"].s();
        let parent = r["parent"].s();
        ensure(
            ident(id)
                && ids.insert(id)
                && !name.is_empty()
                && matches!(r["days"].as_i64(), Some(0 | 1 | 7 | 14 | 30 | 90))
                && matches!(scope, "all" | "root" | "nested" | "record" | "tree")
                && matches!(files, "any" | "with" | "without")
                && r["favorite"].is_boolean()
                && r["parent"].is_string()
                && if scope == "tree" {
                    ident(parent)
                } else {
                    parent.is_empty()
                },
            422,
            BAD,
        )?;
        if scope == "tree" {
            need(s.role(parent) > 0 && !s.hidden(parent))?;
        }
        clean.push(
            json!({"id":id, "name":name, "term":term, "days":r["days"], "scope":scope,
            "parent":parent,"files":files, "favorite":r["favorite"]}),
        );
    }
    Ok(J::Array(clean))
}

// Save the visible edits without deleting pins omitted by the access projection.
fn restore_hidden(s: &Scope, old: &J, tabs: &mut [J], rules: Option<&mut J>) -> Result<()> {
    let hidden = |pid: &str| s.cat.pages.contains_key(pid) && (s.role(pid) == 0 || s.hidden(pid));
    for tab in tabs {
        let Some(previous) = old["tabs"].items().iter().find(|t| t["id"] == tab["id"]) else {
            continue;
        };
        for group in ["sections", "shortcuts"] {
            for (index, key) in map_strings(&previous[group]).enumerate() {
                if !(key.starts_with("view:") || key.starts_with("page:"))
                    || !hidden(key.split(':').nth(1).unwrap_or("")) {
                    continue;
                }
                let entries = tab[group].list_mut()?;
                entries.insert(index.min(entries.len()), key.into());
                if let Some(options) = previous["options"].get(key) {
                    tab["options"][key] = options.clone();
                }
            }
        }
    }
    if let Some(rules) = rules {
        let entries = rules.list_mut()?;
        for (index, rule) in old["collections"].items().iter().enumerate() {
            if hidden(rule["parent"].s()) && !entries.iter().any(|r| r["id"] == rule["id"]) {
                entries.insert(index.min(entries.len()), rule.clone());
            }
        }
    }
    Ok(())
}

pub fn sidebar(s: &Scope, m: &J) -> Result<J> {
    need(!s.u.public())?;
    let tabs = m["tabs"].items();
    ensure(
        (1..=6).contains(&tabs.len()) && dump(&m["tabs"]).chars().count() <= 32768,
        422,
        "侧边栏设置无效",
    )?;
    let mut ids = HashSet::new();
    let mut clean = vec![];
    for t in tabs {
        ensure(
            ident(t["id"].s()) && ids.insert(t["id"].s()),
            422,
            "选项卡无效",
        )?;
        let mut entry = json!({"id":t["id"],"name":text(&t["name"],32,false)?.trim(),"options":{}});
        for (k, allowed, prefix, size) in [
            ("shortcuts", SHORTCUTS, "page", 2),
            ("sections", SECTIONS, "view", 4),
        ] {
            ensure(
                t[k].is_array() && t[k].items().len() <= 25,
                422,
                "侧边栏项目过多",
            )?;
            let mut unique = HashSet::new();
            for key in map_strings(&t[k]) {
                ensure(!key.is_empty() && unique.insert(key), 422, "侧边栏项目无效")?;
                if !allowed.contains(&key) {
                    let parts = key.split(':').collect::<Vec<_>>();
                    ensure(
                        parts.len() == size
                            && parts[0] == prefix
                            && parts[1..].iter().all(|i| ident(i)),
                        422,
                        "快捷方式无效",
                    )?;
                    need(s.role(parts[1]) > 0 && !s.hidden(parts[1]))?;
                }
            }
            entry[k] = t[k].clone();
        }
        ensure(
            map_strings(&t["sections"])
                .filter(|x| x.starts_with("view:"))
                .count()
                <= 3,
            422,
            "每个选项卡最多固定三个视图",
        )?;
        ensure(
            t.get("options").is_none_or(J::is_object),
            422,
            "版块设置无效",
        )?;
        for (k, v) in t["options"].entries() {
            ensure(
                map_strings(&t["sections"]).any(|x| x == k) && v.is_object(),
                422,
                "版块设置无效",
            )?;
            let default = if matches!(k.as_str(), "private" | "favorite" | "shared" | "spaces") {
                0
            } else {
                10
            };
            let limit = v.get("limit").map_or(Some(default), J::as_i64);
            ensure(
                matches!(limit, Some(0 | 5 | 10 | 15 | 20)),
                422,
                "显示数量无效",
            )?;
            let sort = opt(v, "sort", "default");
            let source = opt(v, "source", "all");
            ensure(
                matches!(sort, "default" | "edited" | "title")
                    && matches!(source, "all" | "mine" | "others"),
                422,
                "排序或来源无效",
            )?;
            entry["options"][k] = json!({"limit":limit,"sort":sort,"source":source});
        }
        clean.push(entry);
    }
    let mut p = prefs(s.db, &s.u.id)?;
    let v = p["sidebar"]["version"].n();
    if m["version"] != v {
        // Match full sync's projection without sending a notebook to recover
        // this user's sidebar. Revoked pins must stay hidden on a conflict.
        let mut conflict = err(409, "侧边栏已在其他窗口更新，请核对后重试");
        conflict.1["sidebar"] = crate::projection::visible_layout(s, p["sidebar"].take())?;
        conflict.1["access"] = json!(s.cat.epoch);
        return Err(conflict);
    }
    // Older clients only edit tabs. Preserve this account's saved rules.
    let mut rules = if m.get("collections").is_some() {
        collections(s, &m["collections"])?
    } else {
        p["sidebar"]["collections"].clone()
    };
    restore_hidden(s, &p["sidebar"], &mut clean, m.get("collections").map(|_| &mut rules))?;
    for tab in &clean {
        ensure(tab["shortcuts"].items().len() <= 25 && tab["sections"].items().len() <= 25,
               422, "含暂时隐藏的项目，每组最多 25 项")?;
        ensure(map_strings(&tab["sections"]).filter(|k| k.starts_with("view:")).count() <= 3,
               422, "含暂时隐藏的视图，每个选项卡最多固定三个视图")?;
    }
    ensure(rules.items().len() <= 32, 422, "含暂时隐藏的集合，最多 32 个动态集合")?;
    p["sidebar"] = json!({"version":v+1,"tabs":clean});
    if rules.is_array() {
        p["sidebar"]["collections"] = rules;
    }
    set_prefs(s.db, &s.u.id, &p)?;
    crate::projection::visible_layout(s, p["sidebar"].take())
}
const SECONDARY_READY_KEY: &str = "automation_secondary_ready";
const LEGACY_BACKLOG_JOB_INFO: &str =
    "升级前副空间积压任务已暂停，未自动执行。核对后请手动重新运行";

fn ensure_secondary_baseline(s: &Scope) -> Result<()> {
    if s.site.id.is_empty() || found(s.db, "SELECT 1 FROM meta WHERE k=?", [SECONDARY_READY_KEY])? {
        return Ok(());
    }
    let db = s.db;
    let stamp = now();
    let affected: HashSet<String> = all(
        db,
        "SELECT DISTINCT agent FROM jobs WHERE status IN ('queued','running')",
        [],
    )?
    .into_iter()
    .map(|r| r["agent"].s().to_owned())
    .collect();
    let paused_jobs = db.execute(
        "UPDATE jobs SET status='paused',done=?,info=? WHERE status IN ('queued','running')",
        params![stamp, LEGACY_BACKLOG_JOB_INFO],
    )?;
    let mut paused_agents = 0usize;
    for row in all(db, "SELECT id,settings,updated FROM agents", [])? {
        let Ok(mut cfg) = parse(row["settings"].s()) else {
            continue;
        };
        if !cfg.is_object() || opt(&cfg, "trigger", "manual") == "manual" {
            continue;
        }
        let id = row["id"].s();
        if !cfg["enabled"].yes() && !affected.contains(id) {
            continue;
        }
        cfg["enabled"] = false.into();
        cfg["needsReview"] = true.into();
        cfg["pausedReason"] = "legacy_secondary".into();
        cfg["version"] = uid().into();
        db.execute(
            "UPDATE agents SET settings=?,updated=? WHERE id=?",
            params![dump(&cfg), stamp.max(row["updated"].n() + 1), id],
        )?;
        paused_agents += 1;
    }
    db.execute(
        "INSERT OR REPLACE INTO meta VALUES(?,?)",
        params![SECONDARY_READY_KEY, stamp.to_string()],
    )?;
    if paused_jobs > 0 || paused_agents > 0 {
        db.execute(
            "INSERT INTO log(user,action,target,stamp) VALUES(?,?,?,?)",
            params![
                "system",
                "secondary-backlog-quarantine",
                format!("agents:{paused_agents},jobs:{paused_jobs}"),
                stamp
            ],
        )?;
    }
    Ok(())
}

pub fn fire(s: &Scope, cmd: &str, m: &J) -> Result<()> {
    if !s.u.member() {
        return Ok(());
    }
    ensure_secondary_baseline(s)?;
    let db = s.db;
    let delta = &m["delta"];
    for row in all(
        db,
        "SELECT id,name,settings FROM agents WHERE user=?",
        [&s.u.id],
    )? {
        let cfg = parse(row["settings"].s())?;
        if !cfg["enabled"].yes() || cfg["needsReview"].yes() {
            continue;
        }
        let mut events = string_set(&cfg["events"]);
        events.insert(cfg["trigger"].s());
        let pages = string_set(&cfg["pages"]);
        let dbs = string_set(&cfg["dbs"]);
        let hit = if cmd == "comment" && pages.contains(m["page"].s()) {
            events.contains("comment")
                || events.contains("mention")
                    && row["name"].yes()
                    && Regex::new(&format!(
                        r"(?:^|[^\w一-鿿])[@＠]{}(?:$|[\s,.;:!?，。；：！？、)\]】>])",
                        regex::escape(row["name"].s())
                    ))
                    .is_ok_and(|p| p.is_match(m["body"].s()))
        } else if cmd == "commit" {
            events.contains("meeting") && pages.contains(m["meeting"].s())
                || events.contains("change")
                    && delta["dbs"]
                        .entries()
                        .keys()
                        .any(|k| dbs.contains(k.as_str()))
                || delta["pages"].entries().iter().any(|(k, p)| {
                    p.yes()
                        && (pages.contains(k.as_str()) && events.contains("change")
                            || dbs.contains(p["db"].s())
                                && (events.contains("change")
                                    || events.contains("record")
                                        && !m["versions"]["pages"][k].yes()))
                })
        } else {
            false
        };
        if hit {
            let stamp = now();
            let key = row["id"].s();
            db.execute("INSERT INTO jobs SELECT ?,?,?,'queued','',NULL WHERE NOT EXISTS(SELECT 1 FROM jobs WHERE agent=? AND status IN ('queued','running')) AND (SELECT COUNT(*) FROM jobs WHERE agent=? AND created>? AND status!='paused')<16",params![uid(),key,stamp,key,key,stamp-3600000])?;
        }
    }
    Ok(())
}
