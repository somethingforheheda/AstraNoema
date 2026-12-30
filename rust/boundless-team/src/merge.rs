//! Three-way block merge used by the collaborative rich-text ordering code.
use serde_json::Value;
use std::collections::{HashMap, HashSet};

fn blocks_by_id(page: &Value) -> (Vec<String>, HashMap<String, Value>) {
    let mut order = Vec::new();
    let mut map = HashMap::new();
    if let Some(arr) = page.get("blocks").and_then(Value::as_array) {
        for b in arr {
            if let Some(id) = b.get("id").and_then(Value::as_str) {
                order.push(id.to_string());
                map.insert(id.to_string(), b.clone());
            }
        }
    }
    (order, map)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageConflict {
    pub page_id: String,
    pub blocks: Vec<String>,
    pub fields: Vec<String>,
}

/// Extract maximal contiguous runs of blocks in `include_ids` from `ord`,
/// anchored to the nearest surviving base blocks on the left and right.
fn extract_anchored_runs<'a>(
    ord: &'a [String],
    surviving_base: &HashSet<&str>,
    include_ids: &HashSet<&str>,
) -> Vec<(Option<&'a str>, Option<&'a str>, Vec<String>)> {
    let mut runs = Vec::new();
    let mut last_surviving: Option<&'a str> = None;
    let mut current_run: Vec<String> = Vec::new();
    let mut run_left: Option<&'a str> = None;

    for id in ord {
        if surviving_base.contains(id.as_str()) {
            if !current_run.is_empty() {
                runs.push((
                    run_left,
                    Some(id.as_str()),
                    std::mem::take(&mut current_run),
                ));
            }
            last_surviving = Some(id.as_str());
        } else if include_ids.contains(id.as_str()) {
            if current_run.is_empty() {
                run_left = last_surviving;
            }
            current_run.push(id.clone());
        }
        // Deleted base blocks are skipped so surviving anchors bind cleanly across deletions.
    }
    if !current_run.is_empty() {
        runs.push((run_left, None, current_run));
    }
    runs
}

/// Merge user-inserted and AI-inserted block ID sequences within the SAME base slot.
///
/// - Shared newly-inserted block IDs (`user ∩ ai`) MUST appear in the exact same relative order
///   on both sides; otherwise returns `None` (`409 block_order` conflict).
/// - When shared IDs are order-compatible, they act as intra-slot anchors partitioning both
///   sequences into sub-intervals so every constraint from both sides is preserved cleanly
///   (e.g. `user=[X], ai=[Y,X] => [Y,X]`, `user=[Y,X], ai=[X] => [Y,X]`, `user=[X,Z], ai=[Y,X] => [Y,X,Z]`).
fn merge_slot_sequences(user_seq: &[String], ai_seq: &[String]) -> Option<Vec<String>> {
    if ai_seq.is_empty() {
        return Some(user_seq.to_vec());
    }
    if user_seq.is_empty() {
        return Some(ai_seq.to_vec());
    }
    let ai_set: HashSet<&str> = ai_seq.iter().map(String::as_str).collect();
    let user_set: HashSet<&str> = user_seq.iter().map(String::as_str).collect();
    let u_common: Vec<&str> = user_seq
        .iter()
        .map(String::as_str)
        .filter(|id| ai_set.contains(id))
        .collect();
    let p_common: Vec<&str> = ai_seq
        .iter()
        .map(String::as_str)
        .filter(|id| user_set.contains(id))
        .collect();
    if u_common != p_common {
        return None;
    }

    let mut out = Vec::with_capacity(user_seq.len() + ai_seq.len() - u_common.len());
    let mut ui = 0usize;
    let mut pi = 0usize;
    for anchor in u_common {
        while ui < user_seq.len() && user_seq[ui] != anchor {
            out.push(user_seq[ui].clone());
            ui += 1;
        }
        while pi < ai_seq.len() && ai_seq[pi] != anchor {
            out.push(ai_seq[pi].clone());
            pi += 1;
        }
        out.push(anchor.to_string());
        ui += 1;
        pi += 1;
    }
    while ui < user_seq.len() {
        out.push(user_seq[ui].clone());
        ui += 1;
    }
    while pi < ai_seq.len() {
        out.push(ai_seq[pi].clone());
        pi += 1;
    }
    Some(out)
}

/// Resolve an anchor pair `(left_surviving, right_surviving)` to an unambiguous insertion slot
/// `0..=skeleton.len()`. Returns `None` if a concurrent reorder separated the left and right anchors.
fn resolve_unambiguous_slot(
    left: Option<&str>,
    right: Option<&str>,
    skel_pos: &HashMap<&str, usize>,
    skel_len: usize,
) -> Option<usize> {
    let left_slot = match left {
        Some(l) => skel_pos.get(l)? + 1,
        None => 0,
    };
    let right_slot = match right {
        Some(r) => *skel_pos.get(r)?,
        None => skel_len,
    };
    if left_slot == right_slot {
        Some(left_slot)
    } else {
        None
    }
}

/// 3-way merge of a page: `(base, current, proposed) -> Ok((merged_page, was_merged)) | Err(PageConflict)`.
///
/// Guarantees:
/// 1. Surviving block set is computed FIRST by block ID — a block deleted by either side
///    is NEVER resurrected by the other side's reorder.
/// 2. Edit-vs-delete or divergent edit-vs-edit on the same block returns `Err(PageConflict)`.
/// 3. Surviving base blocks merge order cleanly when at most one side reordered (or both
///    reordered identically); conflicting reorders return `Err(PageConflict { fields: ["block_order"] })`.
/// 4. Newly inserted blocks from either side are placed using two-sided surviving anchors;
///    if anchors remain adjacent in the merged skeleton, insertions preserve exact relative
///    position and contiguous order; if a concurrent reorder split the anchors apart,
///    returns `Err(PageConflict)` instead of silently moving blocks to the end.
pub fn merge_page_three_way(
    pid: &str,
    base: &Value,
    current: &Value,
    proposed: &Value,
) -> Result<(Value, bool), PageConflict> {
    if current == base {
        return Ok((proposed.clone(), false));
    }

    let mut conflict_blocks: Vec<String> = Vec::new();
    let mut conflict_fields: Vec<String> = Vec::new();

    let Some(base_obj) = base.as_object() else {
        return Err(PageConflict {
            page_id: pid.to_string(),
            blocks: vec![],
            fields: vec!["page".into()],
        });
    };
    let Some(cur_obj) = current.as_object() else {
        return Err(PageConflict {
            page_id: pid.to_string(),
            blocks: vec![],
            fields: vec!["page".into()],
        });
    };
    let Some(prop_obj) = proposed.as_object() else {
        return Err(PageConflict {
            page_id: pid.to_string(),
            blocks: vec![],
            fields: vec!["page".into()],
        });
    };

    let mut merged = cur_obj.clone();

    // 1. Merge top-level page fields (including title, excluding id/blocks/updated)
    let mut all_keys: HashSet<&str> = HashSet::new();
    for k in base_obj.keys().chain(cur_obj.keys()).chain(prop_obj.keys()) {
        if k != "id" && k != "blocks" && k != "updated" {
            all_keys.insert(k.as_str());
        }
    }
    let mut sorted_keys: Vec<&str> = all_keys.into_iter().collect();
    sorted_keys.sort_unstable();
    for k in sorted_keys {
        let bv = base_obj.get(k);
        let cv = cur_obj.get(k);
        let pv = prop_obj.get(k);
        let ai_changed = pv != bv;
        let cur_changed = cv != bv;
        if ai_changed && cur_changed && pv != cv {
            conflict_fields.push(k.to_string());
        } else if ai_changed {
            match pv {
                Some(v) => {
                    merged.insert(k.to_string(), v.clone());
                }
                None => {
                    merged.remove(k);
                }
            }
        }
    }

    // 2. Step A: Determine surviving block set & content conflicts by block ID
    let (base_ord, base_map) = blocks_by_id(base);
    let (cur_ord, cur_map) = blocks_by_id(current);
    let (prop_ord, prop_map) = blocks_by_id(proposed);

    let mut surviving_content: HashMap<String, Value> = HashMap::new();
    let mut surviving_base: HashSet<&str> = HashSet::new();

    for bid in &base_ord {
        let bv = &base_map[bid];
        let cv = cur_map.get(bid);
        let pv = prop_map.get(bid);
        let user_deleted = cv.is_none();
        let ai_deleted = pv.is_none();
        let user_modified = cv.is_some_and(|v| v != bv);
        let ai_modified = pv.is_some_and(|v| v != bv);

        if (user_deleted && ai_modified)
            || (ai_deleted && user_modified)
            || (user_modified && ai_modified && cv != pv)
        {
            conflict_blocks.push(bid.clone());
            continue;
        }

        if !user_deleted && !ai_deleted {
            let chosen = if ai_modified {
                pv.unwrap().clone()
            } else {
                cv.unwrap().clone()
            };
            surviving_base.insert(bid.as_str());
            surviving_content.insert(bid.clone(), chosen);
        }
    }

    let mut user_only_added: HashSet<&str> = HashSet::new();
    let mut ai_only_added: HashSet<&str> = HashSet::new();
    let mut both_added: HashSet<&str> = HashSet::new();

    for bid in &cur_ord {
        if !base_map.contains_key(bid) {
            if let Some(pv) = prop_map.get(bid) {
                if cur_map.get(bid) != Some(pv) {
                    conflict_blocks.push(bid.clone());
                } else {
                    both_added.insert(bid.as_str());
                    surviving_content.insert(bid.clone(), pv.clone());
                }
            } else {
                user_only_added.insert(bid.as_str());
                surviving_content.insert(bid.clone(), cur_map[bid].clone());
            }
        }
    }
    for bid in &prop_ord {
        if !base_map.contains_key(bid) && !cur_map.contains_key(bid) {
            ai_only_added.insert(bid.as_str());
            surviving_content.insert(bid.clone(), prop_map[bid].clone());
        }
    }

    // 3. Step B: Merge order of surviving base blocks
    let base_seq: Vec<&str> = base_ord
        .iter()
        .map(String::as_str)
        .filter(|id| surviving_base.contains(id))
        .collect();
    let cur_seq: Vec<&str> = cur_ord
        .iter()
        .map(String::as_str)
        .filter(|id| surviving_base.contains(id))
        .collect();
    let prop_seq: Vec<&str> = prop_ord
        .iter()
        .map(String::as_str)
        .filter(|id| surviving_base.contains(id))
        .collect();

    let user_reordered = cur_seq != base_seq;
    let ai_reordered = prop_seq != base_seq;
    if user_reordered && ai_reordered && cur_seq != prop_seq {
        conflict_fields.push("block_order".into());
    }

    if !conflict_blocks.is_empty() || !conflict_fields.is_empty() {
        return Err(PageConflict {
            page_id: pid.to_string(),
            blocks: conflict_blocks,
            fields: conflict_fields,
        });
    }

    let skeleton: Vec<&str> = if ai_reordered { prop_seq } else { cur_seq };
    let skel_pos: HashMap<&str, usize> = skeleton
        .iter()
        .enumerate()
        .map(|(idx, id)| (*id, idx))
        .collect();

    // 4. Step C: Anchor & merge newly inserted runs from BOTH user and AI (including shared IDs)
    let mut user_all_added = user_only_added.clone();
    user_all_added.extend(both_added.iter().copied());
    let mut ai_all_added = ai_only_added.clone();
    ai_all_added.extend(both_added.iter().copied());

    let user_runs = extract_anchored_runs(&cur_ord, &surviving_base, &user_all_added);
    let ai_runs = extract_anchored_runs(&prop_ord, &surviving_base, &ai_all_added);

    let mut user_slot_seqs: Vec<Vec<String>> = vec![Vec::new(); skeleton.len() + 1];
    let mut ai_slot_seqs: Vec<Vec<String>> = vec![Vec::new(); skeleton.len() + 1];
    let mut user_shared_slot: HashMap<String, usize> = HashMap::new();
    let mut order_conflict = false;

    for (left, right, run) in user_runs {
        match resolve_unambiguous_slot(left, right, &skel_pos, skeleton.len()) {
            Some(slot) => {
                for id in &run {
                    if both_added.contains(id.as_str()) {
                        user_shared_slot.insert(id.clone(), slot);
                    }
                }
                user_slot_seqs[slot].extend(run);
            }
            None => {
                order_conflict = true;
            }
        }
    }
    for (left, right, run) in ai_runs {
        match resolve_unambiguous_slot(left, right, &skel_pos, skeleton.len()) {
            Some(slot) => {
                for id in &run {
                    if both_added.contains(id.as_str()) && user_shared_slot.get(id) != Some(&slot) {
                        order_conflict = true;
                    }
                }
                ai_slot_seqs[slot].extend(run);
            }
            None => {
                order_conflict = true;
            }
        }
    }

    let mut slot_runs: Vec<Vec<String>> = Vec::with_capacity(skeleton.len() + 1);
    if !order_conflict {
        for slot in 0..=skeleton.len() {
            match merge_slot_sequences(&user_slot_seqs[slot], &ai_slot_seqs[slot]) {
                Some(merged_slot) => slot_runs.push(merged_slot),
                None => {
                    order_conflict = true;
                    break;
                }
            }
        }
    }

    if order_conflict {
        return Err(PageConflict {
            page_id: pid.to_string(),
            blocks: vec![],
            fields: vec!["block_order".into()],
        });
    }

    // 5. Materialize final ordered blocks
    let mut final_blocks: Vec<Value> = Vec::with_capacity(surviving_content.len());
    for (idx, base_id) in skeleton.iter().enumerate() {
        for added_id in &slot_runs[idx] {
            if let Some(v) = surviving_content.remove(added_id) {
                final_blocks.push(v);
            }
        }
        if let Some(v) = surviving_content.remove(*base_id) {
            final_blocks.push(v);
        }
    }
    for added_id in &slot_runs[skeleton.len()] {
        if let Some(v) = surviving_content.remove(added_id) {
            final_blocks.push(v);
        }
    }

    merged.insert("blocks".into(), Value::Array(final_blocks));
    merged.insert("updated".into(), serde_json::json!(crate::common::now()));
    Ok((Value::Object(merged), true))
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn page_of(ids: &str) -> Value {
        json!({
            "id": "p",
            "title": "t",
            "blocks": ids.chars().map(|ch| {
                json!({ "id": ch.to_string(), "html": ch.to_string(), "type": "text" })
            }).collect::<Vec<_>>()
        })
    }

    fn merge_ids(base: &str, user: &str, ai: &str) -> Result<String, Vec<String>> {
        match merge_page_three_way("p", &page_of(base), &page_of(user), &page_of(ai)) {
            Ok((out, _)) => Ok(out["blocks"]
                .as_array()
                .unwrap()
                .iter()
                .map(|b| b["id"].as_str().unwrap())
                .collect()),
            Err(c) => {
                let mut tags = c.blocks;
                tags.extend(c.fields);
                Err(tags)
            }
        }
    }

    #[test]
    fn lossless_merge_preserves_deletions_reorders_and_anchor_positions() {
        // Reviewer's 3 core scenarios MUST succeed losslessly with exact order:
        assert_eq!(merge_ids("ABC", "AC", "CAB").unwrap(), "CA");
        assert_eq!(merge_ids("ABC", "AXBC", "CAB").unwrap(), "CAXB");
        assert_eq!(merge_ids("ABC", "AC", "ABXC").unwrap(), "AXC");

        // Reverse reorder direction (user reorders, AI deletes or inserts):
        assert_eq!(merge_ids("ABC", "CAB", "AC").unwrap(), "CA");
        assert_eq!(merge_ids("ABC", "CAB", "AXBC").unwrap(), "CAXB");

        // Consecutive multi-block insertions keep contiguous relative order:
        assert_eq!(merge_ids("ABC", "AXYBC", "CAB").unwrap(), "CAXYB");
        assert_eq!(merge_ids("ABC", "CAB", "AXYBC").unwrap(), "CAXYB");
        assert_eq!(merge_ids("ABC", "AC", "ABXYC").unwrap(), "AXYC");

        // Shared newly-inserted block IDs preserve compatible intra-slot order constraints:
        assert_eq!(merge_ids("AB", "AXB", "AYXB").unwrap(), "AYXB");
        assert_eq!(merge_ids("AB", "AYXB", "AXB").unwrap(), "AYXB");
        assert_eq!(merge_ids("AB", "AXZB", "AYXB").unwrap(), "AYXZB");
        assert_eq!(merge_ids("AB", "AXYB", "AXZYB").unwrap(), "AXZYB");
    }

    #[test]
    fn ambiguous_reorder_and_conflicting_reorder_reject_with_block_order() {
        assert_eq!(
            merge_ids("ABC", "CBA", "CAB").unwrap_err(),
            vec!["block_order"]
        );
        // Moving C away from B splits the (B, C) anchor pair around X -> must reject cleanly
        assert_eq!(
            merge_ids("ABC", "ABXC", "CAB").unwrap_err(),
            vec!["block_order"]
        );
        // Moving C before A splits the (start, A) anchor pair around X -> must reject cleanly
        assert_eq!(
            merge_ids("ABC", "XABC", "CAB").unwrap_err(),
            vec!["block_order"]
        );
        // Opposite order of shared newly-inserted blocks inside same slot -> 409 block_order
        assert_eq!(
            merge_ids("AB", "AXYB", "AYXB").unwrap_err(),
            vec!["block_order"]
        );
        // Shared newly-inserted block placed into different base slots -> 409 block_order
        assert_eq!(
            merge_ids("ABC", "AXBC", "ABXC").unwrap_err(),
            vec!["block_order"]
        );
    }

    // Exercise every partial ordering of four IDs. A conflict is correct exactly
    // when both sides impose opposite orders on at least one shared insertion.
    #[test]
    fn shared_slot_preserves_both_orders_or_reports_conflict() {
        fn enumerate(prefix: String, choices: &str, out: &mut Vec<String>) {
            out.push(prefix.clone());
            for id in choices.chars() {
                enumerate(format!("{prefix}{id}"), &choices.replace(id, ""), out);
            }
        }
        fn keep(sequence: &str, ids: &str) -> String {
            sequence.chars().filter(|c| ids.contains(*c)).collect()
        }

        let mut runs = Vec::new();
        enumerate(String::new(), "WXYZ", &mut runs);
        for user in &runs {
            for ai in &runs {
                let left = format!("A{user}B");
                let right = format!("A{ai}B");
                let result = merge_ids("AB", &left, &right);
                let shared = keep(user, ai);
                if shared != keep(ai, user) {
                    assert_eq!(result, Err(vec!["block_order".into()]), "{left}, {right}");
                    continue;
                }
                let merged = result.unwrap_or_else(|e| panic!("{left}, {right}: {e:?}"));
                assert_eq!(keep(&merged, &left), left);
                assert_eq!(keep(&merged, &right), right);
                assert_eq!(merged.len(), 2 + user.len() + ai.len() - shared.len());
            }
        }
    }

    fn sample_page(pid: &str, title: &str, blocks: Vec<(&str, &str)>) -> Value {
        serde_json::json!({
            "id": pid,
            "title": title,
            "blocks": blocks.into_iter().map(|(id, html)| {
                serde_json::json!({ "id": id, "type": "text", "html": html })
            }).collect::<Vec<_>>()
        })
    }

    fn page_seq(ids: &str) -> Value {
        sample_page(
            "p",
            "t",
            ids.chars()
                .map(|ch| {
                    let s = Box::leak(ch.to_string().into_boxed_str());
                    (s as &str, s as &str)
                })
                .collect(),
        )
    }

    fn merged_ids(base: &str, user: &str, ai: &str) -> Result<String, PageConflict> {
        let (out, _) = merge_page_three_way("p", &page_seq(base), &page_seq(user), &page_seq(ai))?;
        Ok(out["blocks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|b| b["id"].as_str().unwrap())
            .collect())
    }

    #[test]
    fn three_way_merge_preserves_deletions_reorders_and_anchor_insertions() {
        // Core cases from peer review: lossless merge + exact order!
        assert_eq!(merged_ids("ABC", "AC", "CAB").unwrap(), "CA");
        assert_eq!(merged_ids("ABC", "AXBC", "CAB").unwrap(), "CAXB");
        assert_eq!(merged_ids("ABC", "AC", "ABXC").unwrap(), "AXC");

        // Reverse direction (user reorders, AI inserts or deletes)
        assert_eq!(merged_ids("ABC", "CAB", "AXBC").unwrap(), "CAXB");
        assert_eq!(merged_ids("ABC", "CAB", "AC").unwrap(), "CA");

        // Contiguous multi-block insertions preserve exact internal order
        assert_eq!(merged_ids("ABC", "AXYBC", "CAB").unwrap(), "CAXYB");
        assert_eq!(merged_ids("ABC", "CAB", "AXYBC").unwrap(), "CAXYB");

        assert_eq!(merged_ids("ABC", "ABC", "CAB").unwrap(), "CAB");
    }

    #[test]
    fn three_way_merge_rejects_ambiguous_reorder_and_delete_vs_edit() {
        // Conflicting reorders -> 409 block_order
        let err = merged_ids("ABC", "CBA", "CAB").unwrap_err();
        assert_eq!(err.fields, vec!["block_order"]);

        // Reorder splits insertion anchors (B and C no longer adjacent) -> 409 block_order
        let err_split = merged_ids("ABC", "ABXC", "CAB").unwrap_err();
        assert_eq!(err_split.fields, vec!["block_order"]);

        // Delete vs edit on same block -> 409 block conflict
        let base = sample_page("p", "t", vec![("A", "a"), ("B", "b"), ("C", "c")]);
        let user_deleted_b = sample_page("p", "t", vec![("A", "a"), ("C", "c")]);
        let ai_edited_b = sample_page("p", "t", vec![("A", "a"), ("B", "b-ai"), ("C", "c")]);
        let err_del_edit =
            merge_page_three_way("p", &base, &user_deleted_b, &ai_edited_b).unwrap_err();
        assert_eq!(err_del_edit.blocks, vec!["B"]);

        // Reverse: user edited B, AI deleted B -> 409 block conflict
        let user_edited_b = sample_page("p", "t", vec![("A", "a"), ("B", "b-user"), ("C", "c")]);
        let ai_deleted_b = sample_page("p", "t", vec![("A", "a"), ("C", "c")]);
        let err_edit_del =
            merge_page_three_way("p", &base, &user_edited_b, &ai_deleted_b).unwrap_err();
        assert_eq!(err_edit_del.blocks, vec!["B"]);
    }

    #[test]
    fn three_way_merge_preserves_parallel_edits_on_different_blocks() {
        let base = sample_page("p1", "Doc", vec![("b1", "orig 1"), ("b2", "orig 2")]);
        let current = sample_page(
            "p1",
            "Doc",
            vec![
                ("b1", "orig 1"),
                ("b2", "user edited 2"),
                ("b3", "user added 3"),
            ],
        );
        let proposed = sample_page(
            "p1",
            "Doc",
            vec![
                ("b1", "ai edited 1"),
                ("b2", "orig 2"),
                ("b4", "ai appended 4"),
            ],
        );

        let (merged, was_merged) = merge_page_three_way("p1", &base, &current, &proposed).unwrap();
        assert!(was_merged);
        let blocks = merged["blocks"].as_array().unwrap();
        assert_eq!(blocks.len(), 4);
        assert_eq!(blocks[0]["id"], "b1");
        assert_eq!(blocks[0]["html"], "ai edited 1");
        assert_eq!(blocks[1]["id"], "b2");
        assert_eq!(blocks[1]["html"], "user edited 2");
        assert_eq!(blocks[2]["id"], "b3");
        assert_eq!(blocks[2]["html"], "user added 3");
        assert_eq!(blocks[3]["id"], "b4");
        assert_eq!(blocks[3]["html"], "ai appended 4");
    }
}
