//! A confirmed page version is a portable CRDT checkpoint. We lazily hydrate
//! the affected Y.Text leaves, not all 2,000 paragraphs on a one-letter edit.
//! Structural changes form one sparse Y.Map transaction. Only native updates
//! reproduced from the authorized baseline may enter the committed journal.
use crate::{
    common::*,
    projection::{project_checkpoint, project_page},
    schema,
    scope::Scope,
    store,
};
use yrs::{
    updates::decoder::Decode, Doc, GetString, Map as YMap, OffsetKind, Options, Out, ReadTxn,
    StateVector, Text, Transact, Update,
};

const MAX_FIELDS: usize = 4096;
const MAX_WIRE: usize = 8 << 20;
// Each journal retains up to 32 rows. A large text replica would otherwise
// duplicate the whole UTF-8 paragraph in every row, on top of user history.
const WARM_TEXT: usize = 4 << 10;
const MAX_REBUILD_PAGE: usize = 2 << 20;
const MAX_REBUILD_TEXT: usize = 64 << 10;
pub const MAX_REBUILDS: usize = 4;
const STALE: &str = "文档版本已变化，请同步后重试";
fn check(ok: bool) -> Result<()> {
    ensure(ok, 422, "无效的 Yjs 文档更新")
}

fn replica(client: u64) -> Doc {
    Doc::with_options(Options {
        offset_kind: OffsetKind::Utf16,
        ..Options::with_client_id(client)
    })
}

fn actor(edit: &J) -> Result<u64> {
    let id = edit["client"].as_u64().ok_or_else(invalid)?;
    check((2..=u32::MAX as u64).contains(&id))?;
    Ok(id)
}

fn apply(doc: &Doc, trusted: &[u8]) -> Result<()> {
    let update = Update::decode_v1(trusted).map_err(|_| invalid())?;
    doc.transact_mut()
        .apply_update(update)
        .map_err(|_| invalid())
}

fn seed(doc: &Doc, before: &str) -> Result<()> {
    if before.is_empty() {
        return Ok(());
    }
    let initial = replica(1);
    let text = initial.get_or_insert_text("body");
    text.insert(&mut initial.transact_mut(), 0, before);
    let bytes = initial
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    apply(doc, &bytes)
}

fn valid_offset(s: &str, end: u32) -> bool {
    let mut at = 0;
    for c in s.chars() {
        if at >= end {
            break;
        }
        at += c.len_utf16() as u32;
    }
    at == end
}

struct Leaf {
    text: String,
    update: String,
    snapshot: Option<String>,
}

fn edit_text(before: &str, edit: &J, prior: &J) -> Result<Leaf> {
    let n = |k: &str| {
        edit[k]
            .as_u64()
            .and_then(|v| u32::try_from(v).ok())
            .ok_or_else(invalid)
    };
    let at = n("at")?;
    let remove = n("remove")?;
    let insert = edit["insert"].as_str().ok_or_else(invalid)?;
    check(
        valid_offset(before, at)
            && valid_offset(before, at.checked_add(remove).ok_or_else(invalid)?),
    )?;
    check(remove != 0 || !insert.is_empty())?;
    let d = replica(actor(edit)?);
    let body = d.get_or_insert_text("body");
    if edit["continue"] == true {
        // Native snapshots are generated locally and never returned to a client.
        let saved = prior.as_str().ok_or_else(|| err(409, STALE))?;
        apply(&d, &B64.decode(saved).map_err(|_| internal())?)?;
        ensure(body.get_string(&d.transact()) == before, 409, STALE)?;
    } else {
        seed(&d, before)?;
    }
    let vector = d.transact().state_vector();
    check(vector.get(&d.client_id()) == 0)?;
    let wire = {
        let mut txn = d.transact_mut();
        if remove != 0 {
            body.remove_range(&mut txn, at, remove);
        }
        if !insert.is_empty() {
            body.insert(&mut txn, at, insert);
        }
        B64.encode(txn.encode_update_v1())
    };
    check(edit["update"] == wire)?;
    let txn = d.transact();
    let text = body.get_string(&txn);
    // Bound causal history on frequently edited leaves. Future edits start
    // from the latest authorized text, never from another user's prior state.
    let snapshot = if txn.state_vector().len() <= 32 && text.len() <= WARM_TEXT {
        Some(B64.encode(txn.encode_state_as_update_v1(&StateVector::default())))
    } else {
        None
    };
    Ok(Leaf {
        text,
        update: wire,
        snapshot,
    })
}

fn fields(edit: &J) -> Result<(J, String)> {
    let doc = replica(actor(edit)?);
    let map = doc.get_or_insert_map("fields");
    {
        let mut tx = doc.transact_mut();
        for (k, v) in edit["values"].as_object().ok_or_else(invalid)? {
            map.insert(&mut tx, k.as_str(), v.as_str().ok_or_else(invalid)?);
        }
    }
    let tx = doc.transact();
    let wire = B64.encode(tx.encode_state_as_update_v1(&StateVector::default()));
    check(edit["update"] == wire)?;
    let mut changes = json!({});
    for k in edit["values"].entries().keys() {
        let Some(Out::Any(yrs::Any::String(value))) = map.get(&tx, k) else {
            return Err(invalid());
        };
        changes[k] = J::from(value.as_ref());
    }
    Ok((changes, wire))
}

fn materialize(mut page: J, patch: &J, previous: &J) -> Result<(J, J)> {
    let edits = patch["text"].as_object().ok_or_else(invalid)?;
    check(edits.len() + patch["fields"]["values"].entries().len() <= MAX_FIELDS)?;
    let mut wire = json!({"base":patch["base"], "text":{}});
    let mut blocks: indexmap::IndexMap<String, J> = std::mem::take(page["blocks"].list_mut()?)
        .into_iter()
        .map(|b| (b["id"].s().to_owned(), b))
        .collect();
    let original_len = blocks.len();
    let mut order = None;
    let mut touched = HashSet::new();
    if let Some(edit) = patch.get("fields") {
        let (changes, bytes) = fields(edit)?;
        wire["fields"] = bytes.into();
        for (key, value) in changes.entries() {
            if key == "order" {
                let delta = parse(value.s())?;
                let at = delta["at"].as_u64().ok_or_else(invalid)? as usize;
                let remove = delta["remove"].as_u64().ok_or_else(invalid)? as usize;
                let insert = delta["insert"].as_array().ok_or_else(invalid)?;
                check(at <= original_len && remove <= original_len - at)?;
                check(insert.iter().all(|v| ident(v.s())))?;
                // Newly assigned map keys may already be in blocks. Only the
                // original prefix participates in the order splice.
                let mut ids: Vec<_> = blocks.keys().take(original_len).cloned().collect();
                ids.splice(at..at + remove, insert.iter().map(|v| v.s().to_owned()));
                order = Some(ids);
            } else if let Some(id) = key.strip_prefix("b:") {
                let block = parse(value.s())?;
                check(ident(id) && block["id"] == id && !edits.contains_key(key))?;
                touched.insert(id.to_owned());
                blocks.insert(id.into(), block);
            } else if let Some(key) = key.strip_prefix("p:") {
                check(ident(key) && !matches!(key, "id" | "blocks" | "title"))?;
                if value.s().is_empty() {
                    page.drop_key(key);
                } else {
                    page[key] = parse(value.s())?;
                }
            } else {
                return Err(invalid());
            }
        }
    }
    // Only a contiguous sequence of edits to the same field, with no
    // structural changes, may be combined for a reader who skipped revisions.
    if edits.len() == 1
        && patch["fields"]["values"]
            .entries()
            .keys()
            .all(|k| k == "p:updated")
    {
        wire["leaf"] = J::from(edits.keys().next().unwrap().as_str());
    }
    let mut budget = 64 * 1024;
    for (key, edit) in edits {
        let target = if key == "title" {
            &mut page["title"]
        } else {
            let id = key.strip_prefix("b:").ok_or_else(invalid)?;
            touched.insert(id.to_owned());
            &mut blocks.get_mut(id).ok_or_else(invalid)?["html"]
        };
        let before = target.as_str().ok_or_else(invalid)?;
        if wire["leaf"] == key.as_str() && edit["continue"] != true {
            wire["seed"] = J::from(before.encode_utf16().count());
        }
        let leaf = edit_text(before, edit, &previous["state"][key])?;
        *target = leaf.text.into();
        wire["text"][key] = leaf.update.into();
        if edit["continue"] == true {
            wire["continued"][key] = true.into();
        }
        if let Some(snapshot) = leaf.snapshot.filter(|s| s.len() <= budget) {
            budget -= snapshot.len();
            wire["state"][key] = snapshot.into();
            wire["retain"][key] = true.into();
        }
    }
    page["blocks"] = J::Array(if let Some(ids) = order {
        ids.iter()
            .map(|id| blocks.swap_remove(id).ok_or_else(invalid))
            .collect::<Result<_>>()?
    } else {
        blocks.into_values().collect()
    });
    check(
        page["blocks"]
            .items()
            .iter()
            .filter(|b| touched.contains(b["id"].s()))
            .count()
            == touched.len(),
    )?;
    schema::validate(&page, 0)?;
    schema::page(&page)?;
    Ok((page, wire))
}

pub struct Candidate {
    id: String,
    from: i64,
    wire: J,
}

pub fn expand(s: &Scope, m: &mut J) -> Result<Vec<Candidate>> {
    let Some(updates) = m.map_mut()?.remove("yjs") else {
        return Ok(Vec::new());
    };
    need(!s.u.public() && m["yProtocol"] == 1)?;
    check(
        updates.is_object() && dump(&updates).len() <= MAX_WIRE && updates.entries().len() <= 128,
    )?;
    // A revoked grant is a denial, not a concurrent document conflict.
    need(
        updates
            .entries()
            .keys()
            .all(|id| ident(id) && s.can_write(id)),
    )?;
    ensure(m["access"] == s.cat.epoch, 409, STALE)?;
    let mut log = vec![];
    for (id, patch) in updates.entries() {
        let base = patch["base"].as_i64().ok_or_else(invalid)?;
        let head = s.cat.page_rev(id).ok_or_else(denied)?;
        check(
            base > 0
                && base <= m["since"].n()
                && m["versions"]["pages"][id] == base
                && m["delta"]["pages"].is_object()
                && m["delta"]["pages"][id] == json!({"yjs":1}),
        )?;
        let raw = if head == base {
            raw(s.db, "pages", id)?
        } else {
            store::historical(s.db, "pages", id, base, 64 << 20)?
        };
        let (projected, uniform) = project_checkpoint(s, raw.clone())?;
        let complete = raw == projected;
        let previous = if patch["text"]
            .entries()
            .values()
            .any(|v| v["continue"] == true)
        {
            ensure(complete, 409, STALE)?;
            stored(s, id, base, base)?.ok_or_else(|| err(409, STALE))?
        } else {
            J::Null
        };
        let (page, mut wire) = materialize(projected, patch, &previous)?;
        // Server-only proof. The recipient must also see the complete final
        // page in this access epoch. No client field can assert this property.
        if uniform && raw["parent"] == page["parent"] {
            wire["uniformBase"] = true.into();
        }
        m["delta"]["pages"][id] = page;
        if complete && head == base {
            log.push(Candidate {
                id: id.clone(),
                from: base,
                wire,
            });
        }
    }
    Ok(log)
}

// Only retain the delta if the normal overlay/validation path committed
// exactly this page. A merge, redaction or access change requires a snapshot.
pub fn journal(s: &Scope, m: &J, rev: i64, log: Vec<Candidate>) -> Result<()> {
    for entry in log {
        let id = &entry.id;
        let actual = raw(s.db, "pages", id)?;
        if actual != m["delta"]["pages"][id] || dump(&entry.wire).len() > 256 * 1024 {
            continue;
        }
        s.db.execute(
            "INSERT OR REPLACE INTO page_updates(pid,rev,base,epoch,wire) VALUES(?,?,?,?,?)",
            params![id, rev, entry.from, s.cat.epoch, dump(&entry.wire)],
        )?;
        s.db.execute(
            "DELETE FROM page_updates WHERE pid=? AND rev NOT IN
            (SELECT rev FROM page_updates WHERE pid=? ORDER BY rev DESC LIMIT 32)",
            [id, id],
        )?;
    }
    Ok(())
}

fn stored(s: &Scope, id: &str, last: i64, since: i64) -> Result<Option<J>> {
    let wire = maybe::<String>(
        s.db,
        "SELECT wire FROM page_updates WHERE pid=? AND rev=? AND base<=? AND epoch=?",
        params![id, last, since, s.cat.epoch],
    )?;
    wire.as_deref().map(parse).transpose()
}

// Rebuild one V1 update on a fresh, deterministic client seed. The common
// prefix and suffix must be Unicode scalars, while Y.Text positions are UTF-16.
fn splice_delta(before: &str, after: &str) -> Result<String> {
    let equal_bytes = |left: char, right: char| (left == right).then_some(left.len_utf8());
    let prefix: usize = before
        .chars()
        .zip(after.chars())
        .map_while(|(a, b)| equal_bytes(a, b))
        .sum();
    let tail: usize = before[prefix..]
        .chars()
        .rev()
        .zip(after[prefix..].chars().rev())
        .map_while(|(a, b)| equal_bytes(a, b))
        .sum();
    let at = before[..prefix].encode_utf16().count() as u32;
    let remove = before[prefix..before.len() - tail].encode_utf16().count() as u32;
    let insert = &after[prefix..after.len() - tail];
    let doc = replica(2);
    let body = doc.get_or_insert_text("body");
    seed(&doc, before)?;
    let mut tx = doc.transact_mut();
    if remove > 0 {
        body.remove_range(&mut tx, at, remove);
    }
    if !insert.is_empty() {
        body.insert(&mut tx, at, insert);
    }
    check(body.get_string(&tx) == after)?;
    Ok(B64.encode(tx.encode_update_v1()))
}

fn leaf<'a>(page: &'a J, key: &str) -> Option<&'a str> {
    if key == "title" {
        return page["title"].as_str();
    }
    let id = key.strip_prefix("b:")?;
    page["blocks"].items().iter().find(|b| b["id"] == id)?["html"].as_str()
}

// Native updates assume identical seeds, including UTF-16 offsets. A reader
// might have had a placeholder that the author has since removed. Restrict
// historical reads across direct updates, catch-up and reconstruction.
fn visible_checkpoint(s: &Scope, id: &str, base: i64, budget: &mut usize) -> Result<Option<J>> {
    if *budget == 0 {
        return Ok(None);
    }
    *budget -= 1;
    let Some(size) = maybe::<i64>(
        s.db,
        "SELECT length(data) FROM versions WHERE kind='pages' AND id=? AND rev=? AND data IS NOT NULL",
        params![id, base],
    )? else {
        return Ok(None);
    };
    if size > MAX_REBUILD_PAGE as i64 {
        return Ok(None);
    }
    let Ok(page) = store::historical(s.db, "pages", id, base, MAX_REBUILD_PAGE) else {
        return Ok(None);
    };
    if page["id"] != id || !project_page(s, page.clone()).is_ok_and(|visible| visible == page) {
        return Ok(None);
    }
    Ok(Some(page))
}

fn same_base(s: &Scope, id: &str, first: &J, budget: &mut usize) -> Result<bool> {
    // Entries written by an older server carry no proof. Verify those too.
    Ok(first["uniformBase"] == true
        || visible_checkpoint(s, id, first["base"].n(), budget)?.is_some())
}

// Large paragraphs have no durable native replica. Read at most one
// authorized historical checkpoint after proving a continuous journal.
fn rebuild(
    s: &Scope,
    id: &str,
    base: i64,
    latest: &mut J,
    current: &J,
    budget: &mut usize,
) -> Result<bool> {
    let key = latest["leaf"].s().to_owned();
    let Some(after) = leaf(current, &key) else {
        return Ok(false);
    };
    if *budget == 0 || after.len() > MAX_REBUILD_TEXT {
        return Ok(false);
    }
    let Some(page) = visible_checkpoint(s, id, base, budget)? else {
        return Ok(false);
    };
    let Some(before) = leaf(&page, &key) else {
        return Ok(false);
    };
    if before.len() > MAX_REBUILD_TEXT {
        return Ok(false);
    }
    latest["text"][&key] = splice_delta(before, after)?.into();
    latest["base"] = base.into();
    // The next ordinary edit must start from the confirmed text. Its
    // state vector cannot be inferred from a newly synthesized update.
    latest.drop_key("continued");
    latest.drop_key("retain");
    Ok(true)
}

// Coalesce a missed burst using the server's trusted state vectors. We
// never replay intermediate text (which may already have been deleted).
fn catch_up(
    s: &Scope,
    id: &str,
    since: i64,
    latest: &mut J,
    current: &J,
    budget: &mut usize,
) -> Result<bool> {
    let key = latest["leaf"].s().to_owned();
    let snapshot = latest["state"][&key].s();
    let cold = snapshot.is_empty();
    if key.is_empty() || (cold && *budget == 0) {
        return Ok(false);
    }
    let doc = replica(1);
    if !cold {
        apply(&doc, &B64.decode(snapshot).map_err(|_| internal())?)?;
    }
    let mut cursor = latest["base"].n();
    let mut continued = latest["continued"][&key] == true;
    let mut vector = StateVector::default();
    for _ in 0..32 {
        if !cold && !continued {
            return Ok(false);
        }
        let Some(record) = stored(s, id, cursor, cursor)? else {
            return Ok(false);
        };
        if record["leaf"] != key || record["base"].n() >= cursor {
            return Ok(false);
        }
        // If a previous edit changed the timestamp, include the final one.
        if record.get("fields").is_some() && latest.get("fields").is_none() {
            return Ok(false);
        }
        cursor = record["base"].n();
        continued = record["continued"][&key] == true;
        if cursor <= since {
            if cold {
                return rebuild(s, id, cursor, latest, current, budget);
            }
            // Validate the earliest missed base, not the last journal row.
            if !same_base(s, id, &record, budget)? {
                return Ok(false);
            }
            if continued {
                let Some(base) = stored(s, id, cursor, cursor)? else {
                    return Ok(false);
                };
                let Some(state) = base["state"][&key].as_str() else {
                    return Ok(false);
                };
                let prior = replica(1);
                apply(&prior, &B64.decode(state).map_err(|_| internal())?)?;
                vector = prior.transact().state_vector();
            } else {
                let Some(seed) = record["seed"].as_u64() else {
                    return Ok(false);
                };
                vector.set_max(1, seed as u32);
                latest.drop_key("continued");
            }
            latest["base"] = cursor.into();
            latest["text"][&key] = B64
                .encode(doc.transact().encode_state_as_update_v1(&vector))
                .into();
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn delta(
    s: &Scope,
    id: &str,
    last: i64,
    since: i64,
    current: &J,
    budget: &mut usize,
) -> Result<Option<J>> {
    if !s.can_write(id) {
        return Ok(None);
    }
    let Some(mut record) = stored(s, id, last, last)? else {
        return Ok(None);
    };
    let compatible = if record["base"].n() > since {
        catch_up(s, id, since, &mut record, current, budget)?
    } else {
        same_base(s, id, &record, budget)?
    };
    if !compatible {
        return Ok(None);
    }
    // Explicit allowlist: snapshots, seed clocks and internal data never leave the service.
    record.map_mut()?.retain(|k, _| {
        matches!(
            k.as_str(),
            "base" | "text" | "fields" | "continued" | "retain"
        )
    });
    Ok(Some(record))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rebuilt_splice_preserves_unicode_boundaries_and_can_be_replayed() {
        let prefix = "复核🌲<strong>Résumé</strong>。".repeat(240);
        for (a, b) in [
            ("a😀b", "a🌐b"),
            ("字🦉尾", "字尾"),
            ("", "🌒"),
            ("𐀀", "𐐀"),
            ("重复重复", "重复"),
            ("e\u{301}", "é"),
            ("相同", "相同"),
        ] {
            let before = format!("{prefix}{a}末尾");
            let after = format!("{prefix}{b}末尾");
            let delta = B64.decode(splice_delta(&before, &after).unwrap()).unwrap();
            assert!(delta.len() < 128);
            let doc = replica(42);
            let body = doc.get_or_insert_text("body");
            seed(&doc, &before).unwrap();
            for _ in 0..2 {
                apply(&doc, &delta).unwrap();
                assert_eq!(body.get_string(&doc.transact()), after);
            }
        }
    }

    // Yjs 13.6.33, Y.Text("body"), seed 1 "中😀文". Client 42 deletes
    // UTF-16 units 1..3 and inserts "好" in the same transaction.
    fn replace() -> J {
        json!({"client":42, "at":1, "remove":2, "insert":"好", "update":"AQEqAMQBAgEDA+WlvQEBAQEC"})
    }

    #[test]
    fn yjs_utf16_update_matches_yrs_and_rejects_mismatched_operations() {
        let edit = replace();
        let leaf = edit_text("中😀文", &edit, &J::Null).unwrap();
        assert_eq!(leaf.text, "中好文");
        assert!(leaf.snapshot.is_some());
        for (k, v) in [
            ("at", json!(2)),
            ("remove", json!(1)),
            ("client", json!(1)),
            ("insert", json!("字")),
            ("update", json!("AA==")),
        ] {
            let mut changed = edit.clone();
            changed[k] = v;
            assert!(edit_text("中😀文", &changed, &J::Null).is_err());
        }
    }

    #[test]
    fn continued_update_cannot_reuse_an_unrelated_checkpoint() {
        let mut edit = replace();
        let leaf = edit_text("中😀文", &edit, &J::Null).unwrap();
        edit["continue"] = true.into();
        for prior in [J::Null, json!(leaf.snapshot)] {
            let result = edit_text("中😀文", &edit, &prior);
            assert_eq!(result.err().unwrap().0, 409);
        }
    }
}
