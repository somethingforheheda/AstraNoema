//! Mutations here run on a private projection. Only store::save can publish
//! the resulting delta, after a second, independent ACL and schema check.
use crate::{
    common::*,
    markdown::{block, id, new_page},
    tool_api::{col, hidden, meta_page, page, record_host, record_props, require, table},
    tool_write::add,
};
const COLORS: [&str; 9] = [
    "green", "blue", "purple", "yellow", "orange", "pink", "gray", "red", "brown",
];
fn unique(values: &J) -> J {
    let mut seen = HashSet::new();
    J::Array(
        values
            .items()
            .iter()
            .filter(|v| seen.insert(v.s()))
            .cloned()
            .collect(),
    )
}
fn build_col(doc: &mut J, did: &str, def: &J) -> Result<J> {
    let name = def["name"].s().trim();
    let typ = def["type"].s();
    let d = &doc["dbs"][did];
    require(
        !name.is_empty()
            && !reserved(name)
            && !d["columns"].items().iter().any(|c| c["name"] == name),
        "Property name already used or empty",
    )?;
    let width = match typ {
        "text" => 210,
        "url" => 245,
        "date" => 180,
        "check" => 110,
        _ => 150,
    };
    let mut c = json!({"id":id(),"name":name,"type":typ,"width":width,"options":[]});
    match typ {
        "relation" => c["target"] = table(doc, def["target"].s(), false)?["id"].clone(),
        "formula" => {
            let expr = def["formula"].s().trim();
            require(
                !expr.is_empty(),
                "A formula column needs a formula expression",
            )?;
            c["formula"] = expr.into();
        }
        "rollup" => {
            let rel = col(d, def["relation"].s())?;
            require(
                rel["type"] == "relation",
                "The rollup needs a relation property",
            )?;
            let prop = col(table(doc, rel["target"].s(), false)?, def["property"].s())?;
            c.merge(json!({"rel":rel["id"],"prop":prop["id"],"aggregation":opt(def,"aggregation","count")}));
        }
        "select" | "status" | "multi" => {
            let choices = if typ == "status" && !def["options"].yes() {
                json!(["未开始", "进行中", "已完成"])
            } else {
                unique(&def["options"])
            };
            for (i, v) in map_strings(&choices).enumerate() {
                if !v.is_empty() {
                    c["options"].list_mut()?.push(json!({"name":v,"color":if typ=="status"{["gray","blue","green"][i%3]}else{COLORS[i%COLORS.len()]}}));
                }
            }
        }
        _ => (),
    }
    if let Some(palette) = def.get("option_colors") {
        let opts = c["options"].list_mut()?;
        require(
            matches!(typ, "select" | "multi" | "status") && opts.len() == palette.items().len(),
            "Supply one color per distinct option",
        )?;
        for (option, color) in opts.iter_mut().zip(palette.items()) {
            option["color"] = color.clone();
        }
    }
    doc["dbs"][did]["columns"].list_mut()?.push(c.clone());
    Ok(c)
}
fn date(s: &str) -> Result<()> {
    static FORM: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}(?:T[0-9]{2}:[0-9]{2})?$").unwrap()
    });
    require(FORM.is_match(s), "Use YYYY-MM-DD or YYYY-MM-DDTHH:mm")?;
    require(
        !s.starts_with("0000") && boundless_formula::date::parse_date_str(s, 0).is_ok(),
        "Invalid date",
    )
}
fn value(doc: &mut J, did: &str, c: &J, v: &J) -> Result<J> {
    let t = c["type"].s();
    let name = c["name"].s();
    require(
        !matches!(t, "created" | "updated" | "formula" | "rollup" | "id"),
        &format!("Property {name} is read-only"),
    )?;
    if v.is_null() {
        return Ok(J::Null);
    }
    match t {
        "number" => require(
            v.as_f64().is_some_and(|n| n.abs() < 1e308),
            "Expected a finite number",
        )?,
        "check" => require(v.is_boolean(), "Expected true or false")?,
        "date" if v.is_object() => {
            require(
                v.entries().len() == 2 && v.get("start").is_some() && v.get("end").is_some(),
                "Use a date string or {start,end}",
            )?;
            date(v["start"].s())?;
            date(v["end"].s())?;
            require(
                v["start"].s() <= v["end"].s(),
                "End date must not precede start",
            )?;
        }
        "date" => date(v.s())?,
        "select" | "status" | "multi" => {
            let choices = if t == "multi" { v.clone() } else { json!([v]) };
            require(
                choices.is_array() && map_strings(&choices).all(|x| !x.is_empty()),
                "Invalid option(s)",
            )?;
            let d = &mut doc["dbs"][did];
            let locked = d["locked"].yes();
            let field = d["columns"]
                .list_mut()?
                .iter_mut()
                .find(|x| x["id"] == c["id"])
                .ok_or_else(denied)?;
            let options = field["options"].list_mut()?;
            let mut names = options
                .iter()
                .map(|x| x["name"].s().to_owned())
                .collect::<HashSet<_>>();
            for choice in map_strings(&choices) {
                if names.insert(choice.to_owned()) {
                    ensure(!locked, 423, "Cannot add options to a locked database")?;
                    options.push(json!({"name":choice,"color":COLORS[options.len()%9]}));
                }
            }
            if t == "multi" {
                return Ok(unique(&choices));
            }
        }
        "person" => {
            let ids = if v.is_string() { json!([v]) } else { v.clone() };
            require(
                ids.is_array() && ids.items().iter().all(|id| ident(id.s())),
                "Expected user IDs for a person property",
            )?;
            return Ok(unique(&ids));
        }
        "relation" => {
            require(
                v.is_array() && v.items().iter().all(J::is_string),
                "Use an array of page IDs for a relation",
            )?;
            let list = unique(v);
            require(
                !c["single"].yes() || list.items().len() <= 1,
                "Only one related page is allowed",
            )?;
            let templates = string_set(&doc["dbs"][c["target"].s()]["templates"]);
            for id in map_strings(&list) {
                require(
                    !templates.contains(id) && !doc["pages"][id]["template"].yes(),
                    "Cannot relate a template",
                )?;
                require(
                    page(doc, id, false, false)?["db"] == c["target"],
                    "Related record belongs to the wrong database",
                )?;
            }
            return Ok(list);
        }
        "file" => require(*v == json!([]), "Use attach_asset for files")?,
        _ => {
            require(v.is_string(), &format!("Expected text for {name}"))?;
            if t == "url" && v.yes() {
                let lower = v.s().to_ascii_lowercase();
                require(
                    ["http://", "https://"].into_iter().any(|schema| {
                        lower.strip_prefix(schema).is_some_and(|rest| {
                            !rest
                                .split(['?', '#', '/'])
                                .next()
                                .unwrap_or_default()
                                .is_empty()
                        })
                    }),
                    "Use an HTTP(S) URL",
                )?;
            }
        }
    }
    Ok(v.clone())
}
fn single_mirror(doc: &J, c: &J) -> bool {
    c["type"] == "relation"
        && c["mirror"].yes()
        && doc["dbs"][c["target"].s()]["columns"]
            .items()
            .iter()
            .any(|back| back["id"] == c["mirror"] && back["single"].yes())
}
fn occupied(doc: &J, target: &str, mirror: &str, source: &str) -> bool {
    map_strings(&doc["pages"][target]["props"][mirror]).any(|id| {
        let other = &doc["pages"][id];
        id != source && other.is_object() && !other["template"].yes() && !hidden(doc, other)
    })
}
// A record or a whole branch can return after a reverse slot was reassigned.
pub(crate) fn reconcile_restored(doc: &mut J, roots: &HashSet<String>) -> Result<()> {
    if roots.is_empty() {
        return Ok(());
    }
    let mut updates = Vec::new();
    for d in doc["dbs"].entries().values().filter(|d| !d["trash"].yes()) {
        let links: Vec<_> = d["columns"]
            .items()
            .iter()
            .filter(|c| single_mirror(doc, c))
            .collect();
        if links.is_empty() {
            continue;
        }
        for id in map_strings(&d["order"]) {
            let p = &doc["pages"][id];
            if !p.is_object() || p["template"].yes() || hidden(doc, p) {
                continue;
            }
            let mut ancestor = p;
            while ancestor.is_object() && !roots.contains(ancestor["id"].s()) {
                ancestor = &doc["pages"][ancestor["parent"].s()];
            }
            if !ancestor.is_object() {
                continue;
            }
            for c in &links {
                let key = c["id"].s();
                let ids = &p["props"][key];
                let kept: Vec<_> = ids
                    .items()
                    .iter()
                    .filter(|v| !occupied(doc, v.s(), c["mirror"].s(), id))
                    .cloned()
                    .collect();
                if kept.len() != ids.items().len() {
                    page(doc, id, true, false)?;
                    updates.push((id.to_owned(), key.to_owned(), kept));
                }
            }
        }
    }
    for (id, key, kept) in updates {
        doc["pages"][id]["props"][key] = J::Array(kept);
    }
    Ok(())
}
fn write_props(doc: &mut J, pid: &str, props: &J) -> Result<()> {
    let did = doc["pages"][pid]["db"].s().to_owned();
    for (k, raw) in props.entries() {
        let c = col(&doc["dbs"][&did], k)?.clone();
        let key = c["id"].s();
        let v = value(doc, &did, &c, raw)?;
        if c["type"] == "title" {
            doc["pages"][pid]["title"] = v.as_str().unwrap_or("").into();
            continue;
        }
        if c["type"] == "relation" && c["mirror"].yes() {
            let mirror = c["mirror"].s();
            let single = single_mirror(doc, &c);
            let added = string_set(&v);
            let targets = map_strings(&doc["pages"][pid]["props"][key])
                .chain(map_strings(&v))
                .map(str::to_owned)
                .collect::<HashSet<_>>();
            for id in targets {
                let link = added.contains(id.as_str());
                if single && link {
                    require(
                        !occupied(doc, &id, mirror, pid),
                        "Related page is already linked",
                    )?;
                }
                let Some(other) = doc["pages"].get_mut(&id) else {
                    continue;
                };
                if other["template"].yes() {
                    continue;
                }
                let mut list = other["props"][mirror].items().to_vec();
                if link && single {
                    // A trashed record no longer owns the slot.
                    list = vec![json!(pid)];
                } else if !link {
                    list.retain(|x| x != pid);
                } else if !list.iter().any(|x| x == pid) {
                    list.push(json!(pid));
                }
                if list != other["props"][mirror].items() {
                    ensure(!other["locked"].yes(), 423, "Related page is locked")?;
                    other["props"][mirror] = J::Array(list);
                    other["updated"] = now().into();
                }
            }
        }
        if v.is_null() || v == "" || v == json!([]) {
            doc["pages"][pid]["props"].drop_key(key);
        } else {
            doc["pages"][pid]["props"][key] = v;
        }
    }
    Ok(())
}
fn parent_record(doc: &mut J, p: &mut J, did: &str, parent: &str) -> Result<()> {
    let d = &doc["dbs"][did];
    ensure(!d["locked"].yes(), 423, "Database is locked")?;
    if parent.is_empty() {
        p["parent"] = d["page"].clone();
        return Ok(());
    }
    let candidate = page(doc, parent, true, false)?;
    require(
        candidate["db"] == did && !candidate["template"].yes(),
        "Parent must be a row in the same database",
    )?;
    let mut cur = candidate;
    let mut seen = HashSet::new();
    while cur.is_object() {
        require(
            cur["id"] != p["id"] && seen.insert(cur["id"].s()),
            "Circular record hierarchy",
        )?;
        cur = &doc["pages"][cur["parent"].s()];
    }
    p["parent"] = parent.into();
    doc["dbs"][did]["subitems"] = true.into();
    Ok(())
}
pub fn record(doc: &mut J, a: &J, create: bool) -> Result<J> {
    let did = if create {
        a["database_id"].s()
    } else {
        page(doc, a["page_id"].s(), true, false)?["db"].s()
    }
    .to_owned();
    let d = table(doc, &did, false)?;
    let container = d["page"].s().to_owned();
    let mut p = if create {
        page(doc, &container, false, false)?;
        record_host(doc, d)?;
        let mut p = new_page(a["title"].s(), "", a["markdown"].s())?;
        p.merge(json!({"parent":container,"db":did,"num":d["seq"].n()+1}));
        for c in d["columns"].items() {
            if c["type"] == "status" && c["options"].yes() {
                p["props"][c["id"].s()] = c["options"][0]["name"].clone();
            }
        }
        doc["dbs"][&did]["seq"] = p["num"].clone();
        doc["dbs"][&did]["order"].list_mut()?.push(p["id"].clone());
        doc["pages"][&container]["updated"] = now().into();
        p
    } else {
        require(
            a.get("title").is_some()
                || a["properties"].yes()
                || a.get("parent_record_id").is_some(),
            "Specify title, properties or parent_record_id",
        )?;
        let mut p = doc["pages"][a["page_id"].s()].clone();
        if let Some(v) = a.get("title") {
            p["title"] = v.clone();
        }
        p
    };
    if let Some(v) = a.get("parent_record_id") {
        parent_record(doc, &mut p, &did, v.s())?;
    }
    if !create {
        p["updated"] = now().into();
    }
    // Publish the working row to the private document before updating links.
    // Both sides of a self-link must read and write the same properties.
    let key = p["id"].s().to_owned();
    doc["pages"][&key] = p;
    write_props(doc, &key, &a["properties"])?;
    let saved = &doc["pages"][&key];
    let mut result = meta_page(saved);
    result["properties"] = record_props(&doc["dbs"][&did], saved);
    Ok(result)
}
fn empty_view() -> J {
    json!({"id":id(),"name":"表格","layout":"table","filters":[],"sorts":[],"hidden":[],"widths":{},"wrap":{},"calc":{}})
}
pub fn create(doc: &mut J, a: &J) -> Result<J> {
    let pid = if a["page_id"].yes() {
        let p = page(doc, a["page_id"].s(), true, false)?;
        require(!p["database"].yes(), "Select a note for an inline database")?;
        a["page_id"].s().to_string()
    } else {
        let mut p = new_page(a["title"].s(), "", "")?;
        p["database"] = true.into();
        p["full"] = true.into();
        let k = p["id"].s().to_owned();
        doc["pages"][&k] = p;
        if !doc["home"].yes() {
            doc["home"] = k.clone().into();
        }
        k
    };
    let did = id();
    let title = if a["title_column"].yes() {
        a["title_column"].s()
    } else {
        "名称"
    };
    doc["dbs"][&did] = json!({"id":did,"page":pid,"title":a["title"],"order":[],"seq":0,"templates":[],"columns":[{"id":"title","type":"title","name":title,"width":280,"options":[]}]});
    for def in a["columns"].items() {
        build_col(doc, &did, def)?;
    }
    let v = empty_view();
    let mut b = block("database", "");
    b.merge(json!({"db":did,"views":[v]}));
    let out = json!({"database_id":did,"page_id":pid,"block_id":b["id"],"view_id":v["id"],"columns":doc["dbs"][&did]["columns"]});
    add(&mut doc["pages"][pid], vec![b], "")?;
    Ok(out)
}
pub fn property(doc: &mut J, a: &J) -> Result<J> {
    let did = a["database_id"].s();
    let pid = table(doc, did, true)?["page"].s().to_string();
    let c = build_col(doc, did, &a["column"])?;
    doc["pages"][pid]["updated"] = now().into();
    Ok(json!({"database_id":did,"column":c}))
}
fn filters(doc: &J, d: &J, rules: &J) -> Result<J> {
    let mut list = vec![];
    for rule in rules.items() {
        let c = col(d, rule["property"].s())?;
        let kind = c["type"].s();
        let op = rule["op"].s();
        let mut value = rule["value"].s();
        let none = matches!(
            op,
            "checked"
                | "unchecked"
                | "empty"
                | "notEmpty"
                | "thisWeek"
                | "thisMonth"
                | "lastMonth"
                | "last7"
                | "next7"
        );
        require(none || !value.is_empty(), "Expected a filter value")?;
        if matches!(op, "checked" | "unchecked") {
            require(kind == "check", "Select a checkbox for checked/unchecked")?;
        }
        if matches!(
            op,
            "thisWeek" | "thisMonth" | "lastMonth" | "last7" | "next7"
        ) {
            require(
                matches!(kind, "date" | "created" | "updated"),
                "Select a date property for relative dates",
            )?;
        }
        if none {
            value = "";
        } else {
            match kind {
                "number" => require(
                    value.trim().parse::<f64>().is_ok_and(|f| f.is_finite()),
                    "Expected a finite filter value",
                )?,
                "relation" => require(
                    page(doc, value, false, false)?["db"] == c["target"],
                    "Expected a related page ID",
                )?,
                "date" | "created" | "updated"
                    if !matches!(value, "today" | "tomorrow" | "yesterday") =>
                {
                    date(value)?;
                    value = &value[..10];
                }
                _ => (),
            }
        }
        list.push(json!({"col":c["id"],"op":op,"value":value}));
    }
    Ok(J::Array(list))
}
pub fn view(doc: &mut J, a: &J, name: &str) -> Result<J> {
    let create = name != "update_view";
    let did = a["database_id"].s();
    let link = name == "link_database";
    let linked = link || a.get("page_id").is_some() || a.get("block_id").is_some();
    let source = table(doc, did, !linked)?["page"].s().to_owned();
    let mut bid = a["block_id"].clone();
    let pid = if linked {
        require(
            a["page_id"].yes() && (link || bid.yes()),
            "Supply both page_id and block_id for a linked view",
        )?;
        require(
            a.get("subitems").is_none(),
            "Only the source database can change subitems",
        )?;
        let target = a["page_id"].s();
        require(
            !page(doc, target, true, false)?["database"].yes(),
            "Choose a note for a linked view",
        )?;
        if link {
            let mut b = block("database", "");
            b.merge(json!({"db":did,"linked":true,"views":[]}));
            bid = b["id"].clone();
            add(&mut doc["pages"][target], vec![b], "")?;
        }
        target.to_owned()
    } else {
        source
    };
    let d = &doc["dbs"][did];
    let (index, b) = doc["pages"][&pid]["blocks"]
        .items()
        .iter()
        .enumerate()
        .find(|(_, b)| {
            if linked {
                b["id"] == bid
            } else {
                b["db"] == did && !b["linked"].yes()
            }
        })
        .ok_or_else(|| err(404, "Database view not found"))?;
    require(
        b["type"] == "database" && b["db"] == did && b["linked"].yes() == linked,
        "Expected a linked view of this database",
    )?;
    let views = b["views"].items();
    let mut v = if create {
        empty_view()
    } else {
        require(
            a.entries().keys().any(|k| {
                !matches!(
                    k.as_str(),
                    "view_id"
                        | "database_id"
                        | "page_id"
                        | "block_id"
                        | "if_revision"
                        | "dry_run"
                        | "request_id"
                )
            }),
            "No view changes supplied",
        )?;
        views
            .iter()
            .find(|v| v["id"] == a["view_id"])
            .cloned()
            .ok_or_else(|| err(404, "Source view not found"))?
    };
    if let Some(n) = a.get("name") {
        let name = n.s().trim();
        require(
            !name.is_empty()
                && !views
                    .iter()
                    .any(|x| x["id"] != v["id"] && x["name"] == name),
            "View name is empty or in use",
        )?;
        v["name"] = name.into();
    }
    for k in ["layout", "peek", "logic", "chart", "subitems"] {
        if let Some(value) = a.get(k) {
            v[k] = value.clone();
        }
    }
    crate::tool_design::display(&mut v, a)?;
    if let Some(key) = a
        .get("preview")
        .filter(|k| !matches!(k.s(), "none" | "cover" | "content"))
    {
        let field = col(d, key.s())?;
        require(field["type"] == "file", "Preview must be a file property")?;
        v["preview"] = field["id"].clone();
    }
    if let Some(wrap) = a.get("wrap_all") {
        v["wrapAll"] = wrap.clone();
        v["wrap"] = json!({});
    }
    // Do not revive an orphaned or duplicate subgroup from an older view.
    let previous_group = v["group"].clone();
    if !previous_group.yes() || previous_group == v["subGroup"] {
        v.drop_key("subGroup");
    }
    if let Some(k) = a.get("group_by") {
        if k.yes() {
            let c = col(d, k.s())?;
            require(c["type"] != "file", "Cannot group by files")?;
            v["group"] = c["id"].clone();
        } else {
            v.drop_key("group");
        }
    } else if matches!(v["layout"].s(), "board" | "chart") && !v["group"].yes() {
        let cols = d["columns"].items();
        if let Some(c) = cols
            .iter()
            .find(|c| {
                matches!(
                    c["type"].s(),
                    "status" | "select" | "multi" | "check" | "person"
                )
            })
            .or_else(|| {
                if v["layout"] == "chart" {
                    cols.first()
                } else {
                    None
                }
            })
        {
            v["group"] = c["id"].clone();
        }
    }
    if !v["group"].yes() || v["group"] == v["subGroup"] {
        v.drop_key("subGroup");
    }
    if previous_group != v["group"] {
        v.drop_key("collapsed");
    }
    if let Some(k) = a.get("date_column") {
        let date = col(d, k.s())?;
        require(date["type"] == "date", "Expected a date property")?;
        v["date"] = date["id"].clone();
    }
    if matches!(v["layout"].s(), "calendar" | "timeline") && !v["date"].yes() {
        v["date"] = d["columns"]
            .items()
            .iter()
            .find(|c| c["type"] == "date")
            .ok_or_else(|| err(422, "Calendar and timeline need a date property"))?["id"]
            .clone();
    }
    if let Some(key) = a.get("chart_value") {
        if key.yes() {
            let c = col(d, key.s())?;
            require(
                matches!(c["type"].s(), "number" | "rollup" | "formula"),
                "Expected a numeric property",
            )?;
            v["chartValue"] = c["id"].clone();
        } else {
            v.drop_key("chartValue");
        }
    }
    if let Some(keys) = a.get("hidden") {
        let mut hidden = vec![];
        for k in map_strings(keys) {
            let c = col(d, k)?;
            require(c["id"] != "title", "Cannot hide the title column")?;
            hidden.push(c["id"].clone());
        }
        v["hidden"] = unique(&J::Array(hidden));
    }
    if let Some(keys) = a.get("column_order") {
        let mut seen = HashSet::new();
        let mut order = Vec::new();
        for key in map_strings(keys) {
            let cid = &col(d, key)?["id"];
            require(seen.insert(cid.s()), "Duplicate property in column order")?;
            order.push(cid.clone());
        }
        v["columnOrder"] = J::Array(order);
    }
    if let Some(widths) = a.get("column_widths") {
        let mut seen = HashSet::new();
        for item in widths.items() {
            let key = col(d, item["property"].s())?["id"].s();
            require(seen.insert(key), "Duplicate property in column widths")?;
            v["widths"][key] = item["width"].clone();
        }
    }
    if let Some(rules) = a.get("sorts") {
        let mut sorts = vec![];
        for rule in rules.items() {
            sorts.push(json!({"col":col(d,rule["property"].s())?["id"],"desc":rule["desc"].yes()}));
        }
        v["sorts"] = J::Array(sorts);
    }
    if let Some(rules) = a.get("filters") {
        v["filters"] = filters(doc, d, rules)?;
    }
    let out = json!({"database_id":did,"page_id":pid,"block_id":b["id"],"view_id":v["id"],"path":format!("#/{pid}?block={}&view={}",b["id"].s(),v["id"].s()),"view":v});
    if a.get("subitems").is_some() {
        doc["dbs"][did]["subitems"] = true.into();
    }
    let p = &mut doc["pages"][&pid];
    p["updated"] = now().into();
    if let Some(hide) = a.get("hide_title") {
        p["blocks"][index]["hideTitle"] = hide.clone();
    }
    let views = p["blocks"][index]["views"].list_mut()?;
    if create {
        views.push(v);
    } else {
        let original = views
            .iter_mut()
            .find(|x| x["id"] == v["id"])
            .ok_or_else(missing)?;
        *original = v;
    }
    Ok(out)
}
