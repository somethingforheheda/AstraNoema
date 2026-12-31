//! MCP operations use the same data model as the browser editor. A batch
//! mutates a private document and publishes only after validating every step.
use crate::{
    common::*,
    markdown::{self, block, escape, new_page},
    reach::{Graph, Node},
    rich::text_of,
    tool_api::{self, col, meta_page, page, require, table},
    tool_db,
    tool_scope::View,
};
pub fn empty_page(items: &[J]) -> bool {
    matches!(items, [b] if b["type"] == "text"
        && !b["html"].yes() && !b["depth"].yes()
        && ensure_keys(b, &["id", "type", "html", "depth"]))
}

// Match the editor's sameLane and blockSubtreeEnd. An indented first row in
// another column belongs to that column, even on older imported pages.
fn same_lane(a: &J, b: &J) -> bool {
    if !a["columns"].yes() && !b["columns"].yes() {
        return true;
    }
    if !a["columns"].is_string()
        || a["columns"] != b["columns"]
        || a["side"].n() != b["side"].n()
        || [a, b]
            .iter()
            .any(|x| x.get("columnPath").is_some_and(|p| !p.is_array()))
    {
        return false;
    }
    let left = a["columnPath"].items();
    let right = b["columnPath"].items();
    left.len() < 3
        && left.len() == right.len()
        && left
            .iter()
            .zip(right)
            .all(|(x, y)| x["id"].yes() && x["id"] == y["id"] && x["side"] == y["side"])
}

fn subtree_end(items: &[J], index: usize) -> usize {
    let root = &items[index];
    let mut end = index + 1;
    while end < items.len()
        && items[end]["depth"].n() > root["depth"].n()
        && same_lane(root, &items[end])
    {
        end += 1;
    }
    end
}

fn inherit_slot(b: &mut J, anchor: &J) {
    if anchor["columns"].yes() {
        for key in [
            "columns",
            "side",
            "columnRatio",
            "columnCount",
            "columnWidths",
            "columnPath",
        ] {
            if let Some(value) = anchor.get(key) {
                b[key] = value.clone();
            }
        }
    }
}

pub fn add(p: &mut J, mut blocks: Vec<J>, after: &str) -> Result<()> {
    let items = p["blocks"].list_mut()?;
    let at = if after.is_empty() {
        // Preserve trailing paragraphs on populated pages, even if blank.
        if empty_page(items) {
            items.pop();
        }
        items.len()
    } else {
        let index = items
            .iter()
            .position(|b| b["id"] == after)
            .ok_or_else(|| err(404, "Block not found"))?;
        let anchor = &items[index];
        for b in &mut blocks {
            let depth = anchor["depth"].n() + b["depth"].n();
            require(depth <= 8, "Indentation exceeds 8 levels")?;
            if depth > 0 {
                b["depth"] = depth.into();
            }
            inherit_slot(b, anchor);
        }
        subtree_end(items, index)
    };
    items.splice(at..at, blocks);
    p["updated"] = now().into();
    Ok(())
}
// Mirrors notebook_api.compact_columns. Leave groups outside the removal alone.
fn compact_columns(blocks: &mut [J], removed: &[J]) {
    fn levels(b: &J) -> Vec<J> {
        if !b["columns"].is_string() {
            return vec![];
        }
        let mut outer = json!({"id":b["columns"],"side":b["side"].n()});
        if b["columnWidths"].is_array() {
            outer["widths"] = b["columnWidths"].clone();
        }
        let mut slots = vec![outer];
        slots.extend_from_slice(b["columnPath"].items());
        slots
    }
    let mut sides: HashMap<String, Vec<i64>> = HashMap::new();
    for slot in removed.iter().flat_map(levels) {
        sides.entry(slot["id"].s().to_owned()).or_default();
    }
    if sides.is_empty() {
        return;
    }
    for slot in blocks.iter().flat_map(levels) {
        if let Some(active) = sides.get_mut(slot["id"].s()) {
            let side = slot["side"].n();
            if !active.contains(&side) {
                active.push(side);
            }
        }
    }
    for active in sides.values_mut() {
        active.sort_unstable();
    }
    for b in blocks {
        let mut path = levels(b);
        if !path.iter().any(|s| sides.contains_key(s["id"].s())) {
            continue;
        }
        path.retain_mut(|slot| {
            let Some(active) = sides.get(slot["id"].s()) else { return true };
            if active.len() < 2 {
                return false;
            }
            slot["side"] = active.binary_search(&slot["side"].n()).unwrap().into();
            if let Some(weights) = slot["widths"].as_array() {
                slot["widths"] = J::Array(active.iter().map(|i|
                    weights.get(*i as usize).cloned().unwrap_or(json!(1))).collect());
            }
            true
        });
        if path.first().is_none_or(|s| s["id"] != b["columns"]) {
            for key in ["columns", "side", "columnCount", "columnRatio", "columnWidths"] {
                b.drop_key(key);
            }
        }
        b.drop_key("columnPath");
        if !path.is_empty() {
            let outer = path.remove(0);
            b["columns"] = outer["id"].clone();
            b["side"] = outer["side"].clone();
            if outer["widths"].is_array() {
                b["columnWidths"] = outer["widths"].clone();
            }
            if b.get("columnCount").is_some() {
                if let Some(active) = sides.get(outer["id"].s()) {
                    b["columnCount"] = active.len().into();
                }
            }
            if !path.is_empty() {
                b["columnPath"] = J::Array(path);
            }
        }
    }
}

fn move_to(doc: &mut J, id: &str, parent: &str) -> Result<()> {
    require(
        !doc["pages"][id]["db"].yes(),
        "A record belongs to its database",
    )?;
    if !parent.is_empty() {
        let mut dest = page(doc, parent, true, false)?;
        require(!dest["database"].yes(), "Use create_record for a database")?;
        let mut n = 0;
        while dest.is_object() {
            require(
                dest["id"] != id && n <= 140,
                "A page cannot be its own ancestor",
            )?;
            n += 1;
            dest = &doc["pages"][dest["parent"].s()];
        }
    }
    let old = doc["pages"][id]["parent"].s().to_owned();
    if let Some(p) = doc["pages"].get_mut(&old) {
        ensure(!p["locked"].yes(), 423, "Parent page is locked")?;
        let list = p["blocks"].list_mut()?;
        let moved = |b: &J| b["type"] == "page" && b["page"] == id;
        let removed: Vec<_> = list.iter().filter(|b| moved(b)).cloned().collect();
        list.retain(|b| !moved(b));
        compact_columns(list, &removed);
        if list.is_empty() {
            list.push(block("text", ""));
        }
        p["updated"] = now().into();
    }
    if !parent.is_empty() {
        let mut link = block("page", "");
        link["page"] = id.into();
        add(&mut doc["pages"][parent], vec![link], "")?;
    }
    doc["pages"][id]["parent"] = if parent.is_empty() {
        J::Null
    } else {
        id_value(parent)
    };
    Ok(())
}
fn id_value(id: &str) -> J {
    J::from(id)
}
fn remove_tree(doc: &mut J, pid: &str, idx: usize, stamp: i64, keep_parent: bool) -> Result<J> {
    let entries = doc["pages"][pid]["blocks"].list_mut()?;
    require(
        !matches!(entries[idx]["type"].s(), "page" | "database")
            || (entries[idx]["type"] == "database" && entries[idx]["linked"].yes()),
        "Cannot remove a page or source database block",
    )?;
    let end = subtree_end(entries, idx);
    let run = entries.drain(idx..end).collect::<Vec<_>>();
    compact_columns(entries, &run);
    if entries.is_empty() {
        entries.push(block("text", ""));
    }
    let remaining = entries
        .iter()
        .filter(|b| b["type"] == "page")
        .map(|b| b["page"].s().to_string())
        .collect::<HashSet<_>>();
    let children = run
        .iter()
        .filter(|b| {
            b["type"] == "page"
                && !b["linked"].yes()
                && doc["pages"][b["page"].s()]["parent"] == pid
        })
        .map(|b| b["page"].s().to_owned())
        .collect::<HashSet<_>>();
    let sources = run
        .iter()
        .filter(|b| {
            b["type"] == "database" && !b["linked"].yes() && doc["dbs"][b["db"].s()]["page"] == pid
        })
        .map(|b| (b["db"].s().to_owned(), b))
        .collect::<HashMap<_, _>>();
    if !children.is_empty() || !sources.is_empty() {
        let mut graph = Graph::new(children.clone(), sources.keys().cloned().collect());
        for (k, p) in doc["pages"].entries() {
            graph.page(k, p);
        }
        for (k, d) in doc["dbs"].entries() {
            graph.table(k, d.clone());
        }
        graph.pin(doc["home"].s());
        for k in map_strings(&doc["favorites"]) {
            graph.pin(k);
        }
        for (k, p) in doc["pages"].entries() {
            graph.scan(k, p);
        }
        let kept = graph.live();
        for id in children {
            if doc["pages"][&id]["trash"].yes() {
                continue;
            }
            if kept.contains(&Node::Page(id.clone())) {
                if !keep_parent && !remaining.contains(&id) {
                    page(doc, &id, true, false)?;
                    doc["pages"][id]["parent"] = J::Null;
                }
            } else {
                page(doc, &id, true, false)?;
                doc["pages"][id].merge(json!({"trash":stamp,"removedAt":idx}));
            }
        }
        for (id, b) in sources {
            if kept.contains(&Node::Db(id.clone())) {
                continue;
            }
            let db = table(doc, &id, true)?;
            let rows = map_strings(&db["order"])
                .chain(map_strings(&db["templates"]))
                .filter(|k| doc["pages"][*k].is_object() && !doc["pages"][*k]["trash"].yes())
                .map(str::to_owned)
                .collect::<Vec<_>>();
            doc["dbs"][id]
                .merge(json!({"trash":stamp,"removed":{"index":idx,"block":b,"rows":rows}}));
            for k in rows {
                doc["pages"][k]["trash"] = stamp.into();
            }
        }
    }
    Ok(json!({"removed_block_id":run[0]["id"],"removed_blocks":run.len()}))
}
// As in the web editor, prefer surviving siblings in the original lane.
// An old numeric offset alone must not split a subtree or a column group.
fn restore_link(doc: &mut J, pid: &str, parent: &str) -> Result<()> {
    let p = &doc["pages"][pid];
    let items = doc["pages"][parent]["blocks"].items();
    if p["db"].yes()
        || parent.is_empty()
        || items
            .iter()
            .any(|b| b["type"] == "page" && b["page"] == pid)
    {
        return Ok(());
    }
    page(doc, parent, true, true)?;
    let slot = &p["removedSlot"];
    let mut link = block("page", "");
    link["page"] = pid.into();
    if ident(slot["id"].s()) && !items.iter().any(|b| b["id"] == slot["id"]) {
        link["id"] = slot["id"].clone();
    }
    let depth = slot["depth"].n();
    let locate = |key: &str| {
        items.iter().position(|b| {
            b["id"] == slot[key]
                && same_lane(slot, b)
                && !b["trash"].yes()
                && !(b["type"] == "page" && tool_api::hidden(doc, &doc["pages"][b["page"].s()]))
                && !(b["type"] == "database" && doc["dbs"][b["db"].s()]["trash"].yes())
        })
    };
    let root = locate("parent").filter(|&i| depth > 0 && items[i]["depth"].n() == depth - 1);
    let position = if depth == 0 || root.is_some() {
        let end = root.map_or(items.len(), |i| subtree_end(items, i));
        let sibling =
            |&i: &usize| root.is_none_or(|r| r < i) && i < end && items[i]["depth"].n() == depth;
        locate("next")
            .filter(sibling)
            .or_else(|| {
                locate("prev")
                    .filter(sibling)
                    .map(|i| subtree_end(items, i))
            })
            .or(root.map(|_| end))
    } else {
        None
    };
    let index = if let Some(i) = position {
        if depth > 0 {
            link["depth"] = depth.into();
        }
        inherit_slot(&mut link, slot);
        i
    } else {
        let mut at = p["removedAt"]
            .as_u64()
            .map_or(items.len(), |n| (n as usize).min(items.len()));
        while at < items.len()
            && (items[at]["depth"].n() > 0
                || at > 0
                    && items[at]["columns"].yes()
                    && items[at]["columns"] == items[at - 1]["columns"])
        {
            at += 1;
        }
        at
    };
    let host = &mut doc["pages"][parent];
    host["blocks"].list_mut()?.insert(index, link);
    host["updated"] = now().into();
    Ok(())
}
fn restore(doc: &mut J, pid: &str) -> Result<()> {
    let mut roots = HashSet::new();
    let mut id = pid.to_owned();
    let mut count = 0;
    while let Some(p) = doc["pages"].get(&id) {
        require(count < 140, "Invalid parent")?;
        count += 1;
        require(
            !doc["dbs"][p["db"].s()]["trash"].yes(),
            "Restore the database from Trash in the web app first.",
        )?;
        let parent = p["parent"].s().to_owned();
        if p["trash"].yes() || p.get("removedAt").is_some() || p.get("removedSlot").is_some() {
            page(doc, &id, true, true)?;
            if p["trash"].yes() {
                roots.insert(id.clone());
            }
            restore_link(doc, &id, &parent)?;
            let p = &mut doc["pages"][&id];
            for key in ["trash", "removedAt", "removedSlot"] {
                p.drop_key(key);
            }
        }
        id = parent;
    }
    tool_db::reconcile_restored(doc, &roots)
}

fn reorder(p: &mut J, ids: &J) -> Result<J> {
    let pos = map_strings(ids)
        .enumerate()
        .map(|(i, k)| (k, i))
        .collect::<HashMap<_, _>>();
    let entries = p["blocks"].list_mut()?;
    require(
        entries.len() == pos.len()
            && ids.items().len() == pos.len()
            && entries.iter().all(|b| pos.contains_key(b["id"].s())),
        "Supply each block ID exactly once",
    )?;
    for pair in entries.windows(2) {
        if pair[1]["depth"].n() > 0
            || pair[1]["columns"].yes() && pair[1]["columns"] == pair[0]["columns"]
        {
            require(
                pos[pair[1]["id"].s()] == pos[pair[0]["id"].s()] + 1,
                "Keep indented and side-by-side groups together in their original order",
            )?;
        }
    }
    entries.sort_by_key(|b| pos[b["id"].s()]);
    Ok(json!({"block_ids":ids}))
}
fn textual(b: &J) -> bool {
    matches!(
        b["type"].s(),
        "text"
            | "h1"
            | "h2"
            | "h3"
            | "todo"
            | "bullet"
            | "number"
            | "toggle"
            | "quote"
            | "callout"
            | "code"
    )
}
fn replace(p: &mut J, a: &J) -> Result<J> {
    use crate::refs::{attr, tokens, MARK};
    use html5gum::Token;
    let from = a["old"].s();
    let to = a["new"].s();
    require(!from.is_empty(), "Expected nonempty text")?;
    let mut n = 0;
    let mut changed = vec![];
    let mut budget = 32usize << 20;
    for b in p["blocks"].list_mut()? {
        if !textual(b) || a.get("block_id").is_some_and(|key| key != &b["id"]) {
            continue;
        }
        let source = b["html"].s();
        let mut out = String::new();
        let mut start = 0;
        let prior = n;
        // Preserve original markup byte-for-byte. A protected element can
        // contain further spans, including spans of the same tag name.
        let mut protected = Vec::new();
        let mut depth = 0;
        for token in tokens(source).map(Some).chain(std::iter::once(None)) {
            let editable = depth == 0;
            let (end, stop) = match token {
                Some(Token::StartTag(t)) => {
                    if !t.self_closing && t.name.as_slice() != b"br" {
                        if depth > 0 {
                            if t.name.as_slice() == protected {
                                depth += 1;
                            }
                        } else if attr(&t, "contenteditable").eq_ignore_ascii_case("false")
                            || ["data-bl-equation", "data-person", "data-ref", MARK]
                                .iter()
                                .any(|k| t.attributes.contains_key(k.as_bytes()))
                        {
                            protected = t.name.to_vec();
                            depth = 1;
                        }
                    }
                    (t.span.start, t.span.end)
                }
                Some(Token::EndTag(t)) => {
                    if depth > 0 && t.name.as_slice() == protected {
                        depth -= 1;
                    }
                    (t.span.start, t.span.end)
                }
                Some(Token::Comment(t)) => (t.span.start, t.span.end),
                Some(Token::Doctype(t)) => (t.span.start, t.span.end),
                Some(_) => continue,
                None => (source.len(), source.len()),
            };
            let part = source.get(start..end).ok_or_else(invalid)?;
            let tag = source.get(end..stop).ok_or_else(invalid)?;
            start = stop;
            if !editable {
                out += part;
                out += tag;
                continue;
            }
            let decoded = html_escape::decode_html_entities(part);
            let count = decoded.matches(from).count();
            if count > 0 {
                n += count;
                budget = budget
                    .checked_sub(count.saturating_mul(to.len()))
                    .ok_or_else(|| err(413, "内容过大"))?;
                out += &escape(&decoded.replace(from, to));
            } else {
                out += part;
            }
            out += tag;
        }
        if n > prior {
            changed.push(b["id"].clone());
            b["html"] = out.into();
        }
    }
    ensure(
        n > 0,
        404,
        "Exact text not found inside a single formatting span",
    )?;
    ensure(
        n == 1 || a["all"].yes(),
        409,
        "Multiple matches. Specify block_id or all=true.",
    )?;
    Ok(json!({"replacements":n,"block_ids":changed}))
}
fn update_table(b: &mut J, a: &J) -> Result<J> {
    require(
        b["type"] == "table",
        "The target must be a simple table, not a database",
    )?;
    require(
        a["cells"].yes()
            || a["append_rows"].yes()
            || ["header", "first_column", "merges"]
                .iter()
                .any(|k| a.get(*k).is_some()),
        "No cell changes",
    )?;
    let cells = b["cells"].list_mut()?;
    let width = cells.first().ok_or_else(invalid)?.items().len();
    for item in a["cells"].items() {
        let (x, y) = (item["column"].n() as usize, item["row"].n() as usize);
        require(x < width && y < cells.len(), "Cell is outside the table")?;
        cells[y][x] = escape(item["text"].s()).into();
    }
    ensure(
        width.saturating_mul(cells.len() + a["append_rows"].items().len()) <= 1_000_000,
        413,
        "表格过大",
    )?;
    for line in a["append_rows"].items() {
        require(
            line.items().len() <= width,
            "Row has more values than columns",
        )?;
        let mut row = map_strings(line).map(escape).collect::<Vec<_>>();
        row.resize(width, String::new());
        cells.push(json!(row));
    }
    let rows = cells.len();
    for (src, dst) in [
        ("header", "header"),
        ("first_column", "first"),
        ("merges", "merges"),
    ] {
        if let Some(v) = a.get(src) {
            b[dst] = v.clone();
        }
    }
    let mut covered = HashSet::new();
    for rect in b["merges"].items() {
        let [t, l, d, r] = ["top", "left", "bottom", "right"].map(|k| rect[k].n() as usize);
        require(
            t <= d && d < rows && l <= r && r < width && (t != d || l != r),
            "Invalid merged range",
        )?;
        for y in t..=d {
            for x in l..=r {
                require(covered.insert((y, x)), "Merged ranges overlap")?;
                require(
                    (y, x) == (t, l) || text_of(b["cells"][y][x].s()).is_empty(),
                    "Clear covered cells explicitly, or unmerge first.",
                )?;
            }
        }
    }
    Ok(json!({"rows":rows,"columns":width,"block_id":b["id"]}))
}
fn attach(doc: &mut J, pid: &str, a: &J, view: &View, p: &J) -> Result<J> {
    let key = a["asset_id"].s();
    require(hex64(key), "Invalid asset ID")?;
    ensure(view.asset(p, key)?, 404, "Upload asset first")?;
    let (mime, n, _) = crate::files::entry(view.scope.site, key)?;
    let name = a["filename"]
        .s()
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or_default();
    require(
        !name.is_empty() && name.chars().count() <= 255,
        "Invalid filename",
    )?;
    let media = json!({"asset":key,"name":name,"mime":mime,"size":n});
    if a["property"].yes() {
        let c = col(
            table(doc, doc["pages"][pid]["db"].s(), false)?,
            a["property"].s(),
        )?;
        require(c["type"] == "file", "Property must be Files & media")?;
        let k = c["id"].s().to_owned();
        let prop = &mut doc["pages"][pid]["props"][k];
        if prop.is_null() {
            *prop = json!([]);
        }
        prop.list_mut()?.push(media);
        Ok(json!({}))
    } else {
        require(
            !doc["pages"][pid]["database"].yes(),
            "Attach files to a record, not a database",
        )?;
        let kind = mime
            .split('/')
            .next()
            .filter(|kind| matches!(*kind, "image" | "audio" | "video"))
            .unwrap_or("file");
        let mut b = block(kind, "");
        b.merge(json!({"media":media,"caption":a["caption"].s()}));
        let id = b["id"].clone();
        add(&mut doc["pages"][pid], vec![b], "")?;
        Ok(json!({"block_id":id}))
    }
}
fn resolve(v: &mut J, prior: &[J]) -> Result<()> {
    if v.entries().len() == 1 && v.get("$from").is_some() {
        let key = v["$from"].s();
        let (i, k) = key
            .split_once('.')
            .ok_or_else(|| err(422, "Use $from in the form 0.id or 0.database_id"))?;
        require(
            i.len() <= 3
                && i.bytes().all(|b| b.is_ascii_digit())
                && matches!(k, "id" | "database_id" | "block_id" | "page_id" | "view_id"),
            "Invalid result reference",
        )?;
        *v = prior
            .get(i.parse::<usize>().map_err(|_| invalid())?)
            .and_then(|row| row.get(k))
            .filter(|r| r.yes())
            .ok_or_else(|| err(422, "Unknown result reference"))?
            .clone();
    } else if let Some(o) = v.as_object_mut() {
        for item in o.values_mut() {
            resolve(item, prior)?;
        }
    } else if let Some(a) = v.as_array_mut() {
        for x in a {
            resolve(x, prior)?;
        }
    }
    Ok(())
}
pub fn write(
    doc: &mut J,
    name: &str,
    a: &J,
    view: &View,
    p: &J,
    base: &crate::scope::Scope,
) -> Result<J> {
    let stamp = now();
    if name == "batch" {
        let mut prev = vec![];
        for item in a["operations"].items() {
            let sub = item["tool"].s();
            let mut args = item["arguments"].clone();
            resolve(&mut args, &prev)?;
            tool_api::check(p, sub, &args, true)?;
            prev.push(write(doc, sub, &args, view, p, base)?);
        }
        return Ok(json!({"results":prev}));
    }
    if name == "create_page" {
        let new = new_page(a["title"].s(), a["icon"].s(), a["markdown"].s())?;
        let id = new["id"].s().to_owned();
        doc["pages"][&id] = new;
        if a["parent_id"].yes() {
            move_to(doc, &id, a["parent_id"].s())?;
        }
        if let Some(anchor) = a.get("under_toggle_id") {
            require(a["parent_id"].yes(), "Select a parent page for the toggle")?;
            let items = doc["pages"][a["parent_id"].s()]["blocks"].list_mut()?;
            let at = items
                .iter()
                .position(|b| b["id"] == *anchor)
                .ok_or_else(|| err(404, "Block not found"))?;
            let mut link = items
                .pop()
                .ok_or_else(|| err(422, "Missing new page block"))?;
            require(
                link["type"] == "page" && link["page"] == id,
                "Missing new page block",
            )?;
            let toggle = items.get(at).ok_or_else(|| err(422, "Select a toggle"))?;
            let depth = toggle["depth"].n();
            require(
                toggle["type"] == "toggle" && (0..8).contains(&depth),
                "Select a toggle with room for a child",
            )?;
            link["depth"] = (depth + 1).into();
            inherit_slot(&mut link, toggle);
            items.insert(at + 1, link);
        }
        if !doc["home"].yes() {
            doc["home"] = id.as_str().into();
        }
        return Ok(meta_page(&doc["pages"][&id]));
    }
    match name {
        "create_database" => return tool_db::create(doc, a),
        "create_view" | "update_view" | "link_database" => return tool_db::view(doc, a, name),
        "format_page" => return crate::tool_design::format(doc, a),
        "set_widget" => return crate::tool_design::widget(doc, a),
        "add_property" => return tool_db::property(doc, a),
        "create_record" | "update_record" => {
            return tool_db::record(doc, a, name == "create_record")
        }
        _ => (),
    }
    let id = a["page_id"].s();
    page(doc, id, true, name == "restore_page")?;
    let mut result = json!({});
    match name {
        "update_page" => {
            require(
                ["title", "icon", "parent_id"]
                    .iter()
                    .any(|k| a.get(*k).is_some()),
                "Specify title, icon, or parent_id",
            )?;
            if let Some(title) = a.get("title") {
                let p = &doc["pages"][id];
                if p["database"].yes() {
                    let did = p["blocks"][0]["db"].s().to_owned();
                    table(doc, &did, true)?;
                    doc["dbs"][did]["title"] = title.clone();
                }
                doc["pages"][id]["title"] = title.clone();
            }
            if let Some(icon) = a.get("icon") {
                doc["pages"][id]["icon"] = icon.clone();
            }
            if a.get("parent_id").is_some() {
                move_to(doc, id, a["parent_id"].s())?;
            }
        }
        "trash_page" => doc["pages"][id]["trash"] = stamp.into(),
        "restore_page" => restore(doc, id)?,
        "append_markdown" => {
            require(
                !doc["pages"][id]["database"].yes(),
                "Use create_record for a database",
            )?;
            let items = markdown::blocks(a["markdown"].s())?;
            require(!items.is_empty(), "Markdown is empty")?;
            result["block_id"] = items[0]["id"].clone();
            result["block_ids"] = J::Array(items.iter().map(|b| b["id"].clone()).collect());
            add(&mut doc["pages"][id], items, a["after_block_id"].s())?;
        }
        "reorder_blocks" => result = reorder(&mut doc["pages"][id], &a["block_ids"])?,
        "update_table" | "edit_block" | "remove_block" => {
            let idx = doc["pages"][id]["blocks"]
                .items()
                .iter()
                .position(|b| b["id"] == a["block_id"])
                .ok_or_else(|| err(404, "Block not found"))?;
            let b = &mut doc["pages"][id]["blocks"][idx];
            if name == "remove_block" {
                // The authorization projection can hide an ancestor. Classify
                // ownership using the account, but mutate only the projected doc.
                let shared = base.cat.pages.contains_key(id) && base.area(id) != "mine";
                result = remove_tree(doc, id, idx, stamp, shared)?;
            } else if name == "update_table" {
                result = update_table(b, a)?;
            } else {
                require(
                    textual(b),
                    "Only textual blocks can be edited with edit_block",
                )?;
                require(
                    ["type", "text", "checked"]
                        .iter()
                        .any(|k| a.get(*k).is_some()),
                    "Specify text, type or checked",
                )?;
                if let Some(typ) = a.get("type") {
                    crate::tool_design::change_type(b, typ)?;
                }
                if let Some(t) = a.get("text") {
                    b["html"] = escape(t.s()).into();
                }
                if let Some(checked) = a.get("checked") {
                    require(b["type"] == "todo", "Only a task can be checked")?;
                    b["checked"] = checked.clone();
                }
                result["block"] = markdown::block_meta(doc, &doc["pages"][id]["blocks"][idx]);
            }
        }
        "replace_text" => result = replace(&mut doc["pages"][id], a)?,
        "attach_asset" => result = attach(doc, id, a, view, p)?,
        _ => return Err(missing()),
    }
    doc["pages"][id]["updated"] = stamp.into();
    let mut out = meta_page(&doc["pages"][id]);
    out.merge(result);
    Ok(out)
}
