//! Apply edits to the actor's projected view without altering hidden rows,
//! inherited links, columns or private inline mentions.
use crate::{common::*, refs, scope::Scope};
fn id(v: &J) -> &str {
    if v.is_object() {
        v["id"].s()
    } else {
        v.s()
    }
}
fn keep_hidden(all: &J, visible: &J, incoming: &mut J) -> Result<()> {
    let seen = visible.items().iter().map(id).collect::<HashSet<_>>();
    let hidden = all
        .items()
        .iter()
        .enumerate()
        .filter(|(_, v)| !seen.contains(id(v)))
        .collect::<Vec<_>>();
    if hidden.is_empty() {
        return Ok(());
    }
    let new = incoming.list_mut()?;
    let ids = new.iter().map(id).collect::<HashSet<_>>();
    ensure(
        hidden.iter().all(|(_, v)| !ids.contains(id(v))),
        403,
        "存在无权限的引用",
    )?;
    let mut rest = std::mem::take(new).into_iter();
    for (i, item) in hidden {
        while new.len() < i {
            if let Some(v) = rest.next() {
                new.push(v);
            } else {
                break;
            }
        }
        new.push(item.clone());
    }
    new.extend(rest);
    Ok(())
}
// Only the author of the latest page edit can reinstate an unchanged
// database block. Compare against what the account is allowed to see now.
fn previous_database_blocks(s: &Scope, pid: &str) -> Result<HashMap<String, (J, J)>> {
    let rev = maybe::<i64>(
        s.db,
        "SELECT v.rev FROM pages p JOIN events e ON e.rev=p.rev
         JOIN versions v ON v.id=p.id AND v.kind='pages' AND v.rev<p.rev
         WHERE p.id=? AND e.uid=? ORDER BY v.rev DESC LIMIT 1",
        params![pid, s.u.id],
    )?;
    let Some(rev) = rev else {
        return Ok(HashMap::new());
    };
    let old = crate::store::historical(s.db, "pages", pid, rev, 64 << 20)?;
    let shown = crate::projection::project_page(s, old.clone())?;
    let originals = old["blocks"]
        .items()
        .iter()
        .filter(|b| b["type"] == "database")
        .map(|b| (b["id"].s(), b))
        .collect::<HashMap<_, _>>();
    Ok(shown["blocks"]
        .items()
        .iter()
        .filter_map(|b| {
            let key = b["id"].s();
            originals
                .get(key)
                .map(|prior| (key.to_owned(), (b.clone(), (*prior).clone())))
        })
        .collect())
}
pub type RelationLayouts = HashMap<String, HashMap<String, String>>;

// This only tells overlay which values are being converted. Authorization,
// merging and validation of the final schema still happen in the transaction.
pub fn relation_layouts(s: &Scope, dbs: &J) -> RelationLayouts {
    if s.u.public() {
        return HashMap::new();
    }
    dbs.entries()
        .iter()
        .filter(|(did, db)| db["columns"].is_array() && s.db_role(did) >= EDIT)
        .map(|(did, db)| {
            let relations = db["columns"]
                .items()
                .iter()
                .filter(|col| col["type"] == "relation" && ident(col["id"].s()))
                .map(|col| (col["id"].s().to_owned(), col["target"].s().to_owned()))
                .collect();
            (did.clone(), relations)
        })
        .collect()
}

// Unshared and trashed pages remain present in the catalogue. A tombstone
// proves the target of an obsolete link was actually purged.
pub fn purged_target(s: &Scope, did: &str, id: &str) -> Result<bool> {
    if s.cat.pages.contains_key(id) || s.db_role(did) != FULL {
        return Ok(false);
    }
    found(
        s.db,
        "SELECT 1 FROM versions WHERE kind='pages' AND id=? AND data IS NULL",
        [id],
    )
}

pub fn overlay(
    s: &Scope,
    kind: &str,
    old: &J,
    view: &J,
    mut new: J,
    created: &J,
    layouts: &RelationLayouts,
) -> Result<J> {
    let id = new["id"].s().to_owned();
    if kind == "dbs" {
        need(new["page"] == old["page"])?;
        let role = s.db_role(&id);
        need(role >= CONTENT)?;
        let changed = changed_keys(&new, view)
            .into_iter()
            .map(str::to_owned)
            .collect::<HashSet<_>>();
        if role < EDIT || s.u.public() {
            need(
                changed
                    .iter()
                    .all(|k| matches!(k.as_str(), "seq" | "order")),
            )?;
            need(
                (old["seq"].n()..=old["seq"].n() + created["pages"].entries().len() as i64)
                    .contains(&new["seq"].n()),
            )?;
        }
        ensure(role == FULL || !old["locked"].yes(), 403, "数据库已锁定")?;
        let restricted = view["columns"].items().len() != old["columns"].items().len()
            || role < FULL && s.cat.rules.contains_key(&id);
        if restricted {
            ensure(!changed.contains("columns"), 403, "此数据库包含受保护属性")?;
        }
        // A partial projection must never leave hidden rows in a trashed database.
        if changed.contains("trash") || changed.contains("removed") {
            ensure(
                !restricted
                    && view["order"] == old["order"]
                    && view["templates"] == old["templates"],
                403,
                "当前权限仅可移除页面中的区块，不能回收或恢复整个数据库",
            )?;
        }
        for k in ["order", "templates"] {
            keep_hidden(&old[k], &view[k], &mut new[k])?;
        }
        for (k, v) in old.entries() {
            if !changed.contains(k) {
                new[k] = v.clone();
            }
        }
        return Ok(new);
    }
    let role = s.role(&id);
    if role == CONTENT
        && !old["db"].yes()
        && changed_keys(view, &new).iter().all(|k| *k == "updated")
    {
        return Ok(old.clone());
    }
    need(s.can_write(&id))?;
    if old["parent"] != view["parent"] {
        need(!new["parent"].yes())?;
        new["parent"] = old["parent"].clone();
    }
    if old["parent"] != new["parent"] {
        need(!s.u.public() && (role == FULL || old["db"].yes()))?;
    }
    if role < FULL {
        need((!new["locked"].yes() || new["locked"] == old["locked"]) && !old["locked"].yes())?;
        if new["trash"] != old["trash"] {
            need(old["db"].yes() && !s.u.public())?;
        }
        need(new["comments"] == view["comments"])?;
        if let Some(c) = old.get("comments") {
            new["comments"] = c.clone();
        }
    }
    // A projected record may omit its layout along with protected fields.
    if old["primaryProperties"] != view["primaryProperties"] {
        need(new["primaryProperties"] == view["primaryProperties"])?;
        new["primaryProperties"] = old["primaryProperties"].clone();
    }
    if s.u.public() {
        ensure(
            equal_keys(
                old,
                &new,
                &[
                    "template",
                    "database",
                    "trash",
                    "parent",
                    "locked",
                    "icon",
                    "cover",
                    "font",
                    "full",
                    "small",
                    "showcase",
                    "coverMode",
                    "primaryProperties",
                    "num",
                    "created",
                ],
            ),
            403,
            "匿名访客仅可修改页面内容",
        )?;
    }
    let did = old["db"].s();
    if !did.is_empty() {
        if s.db_role(did) == 0 {
            need(!new["props"].yes() && !new["db"].yes())?;
            new["db"] = did.into();
            new["props"] = old["props"].clone();
            if let Some(n) = old.get("num") {
                new["num"] = n.clone();
            }
        } else {
            let cols = s.columns(did)?;
            let mut keys = old["props"]
                .entries()
                .keys()
                .cloned()
                .collect::<HashSet<_>>();
            keys.extend(new["props"].entries().keys().cloned());
            for k in keys {
                if (new["props"].get(&k).is_none() || view["props"].get(&k).is_some())
                    && view["props"][&k] == new["props"][&k]
                {
                    if let Some(v) = old["props"].get(&k) {
                        new["props"][&k] = v.clone();
                    }
                    continue;
                }
                ensure(s.column(did, &k) >= CONTENT, 403, "属性不可修改")?;
                let typ = cols.get(&k).map(|c| c["type"].s()).unwrap_or_default();
                need(!s.u.public() || typ != "person")?;
                if typ == "relation" {
                    let mut restored = new["props"].get(&k).cloned().unwrap_or_else(|| json!([]));
                    let old_target = cols.get(&k).map(|c| c["target"].s());
                    if layouts
                        .get(did)
                        .is_some_and(|new_cols| new_cols.get(&k).map(String::as_str) != old_target)
                    {
                        let mut visible = map_strings(&view["props"][&k]);
                        for id in map_strings(&old["props"][&k]) {
                            if purged_target(s, did, id)? {
                                continue;
                            }
                            ensure(
                                visible.next() == Some(id),
                                409,
                                crate::store::SCHEMA_VALUE_CONFLICT,
                            )?;
                        }
                        ensure(
                            visible.next().is_none(),
                            409,
                            crate::store::SCHEMA_VALUE_CONFLICT,
                        )?;
                        continue;
                    }
                    ensure(
                        restored.is_array() && map_strings(&restored).all(ident),
                        422,
                        "关联记录格式无效",
                    )?;
                    keep_hidden(&old["props"][&k], &view["props"][&k], &mut restored)?;
                    // A restricted projection can omit an existing occupant.
                    ensure(
                        restored.items().len() <= 1 || !cols[&k]["single"].yes(),
                        422,
                        "此关联属性只允许一条记录",
                    )?;
                    if restored.yes() {
                        new["props"][&k] = restored;
                    }
                }
            }
        }
    }
    need(old["db"] == new["db"])?;
    let originals = old["blocks"]
        .items()
        .iter()
        .map(|b| (b["id"].s(), b))
        .collect::<HashMap<_, _>>();
    let shown = view["blocks"]
        .items()
        .iter()
        .map(|b| (b["id"].s(), b))
        .collect::<HashMap<_, _>>();
    let mut previous = None;
    for block in new["blocks"].list_mut()? {
        let id = block["id"].s();
        let before = shown.get(id).copied().unwrap_or(&J::Null);
        let original = originals.get(id).copied().unwrap_or(&J::Null);
        if before == block {
            *block = original.clone();
            continue;
        }
        match block["type"].s() {
            "database" => {
                let did = block["db"].s();
                if !created["dbs"][did].yes() {
                    let db_role = s.db_role(did);
                    need(!s.u.public() && db_role >= EDIT)?;
                    if db_role < FULL && s.cat.rules.contains_key(did) {
                        need(role >= EDIT && original.is_null())?;
                        if previous.is_none() {
                            previous = Some(previous_database_blocks(s, old["id"].s())?);
                        }
                        let (shown, prior) = previous
                            .as_ref()
                            .and_then(|all| all.get(id))
                            .ok_or_else(|| err(403, "没有操作权限"))?;
                        need(shown == block)?;
                        *block = prior.clone();
                        continue;
                    }
                }
            }
            "page" | "link" => {
                let pid = block["page"].s();
                need(!s.u.public() && (s.role(pid) > 0 || created["pages"][pid].yes()))?;
            }
            _ => (),
        }
        refs::retain(s, original, before, block)?;
    }
    let remaining = new["blocks"]
        .items()
        .iter()
        .map(|b| b["id"].s())
        .collect::<HashSet<_>>();
    for (bid, b) in shown {
        if !remaining.contains(bid) {
            refs::retain(s, originals[bid], b, &mut json!({}))?;
        }
    }
    if role < EDIT || s.u.public() {
        for typ in ["database", "page", "link"] {
            need(
                view["blocks"]
                    .items()
                    .iter()
                    .filter(|b| b["type"] == typ)
                    .eq(new["blocks"].items().iter().filter(|b| b["type"] == typ)),
            )?;
        }
    }
    keep_hidden(&old["blocks"], &view["blocks"], &mut new["blocks"])?;
    Ok(new)
}
