//! Typed presentation operations. Never accept raw block JSON, HTML or CSS.
use crate::{
    common::*,
    markdown::{block, id},
    tool_api::{col, page, require, table},
    tool_write::add,
};

const DISPLAY: &[(&str, &str)] = &[
    ("card_size", "cardSize"),
    ("card_ratio", "cardRatio"),
    ("fit", "fit"),
    ("show_page_icon", "showPageIcon"),
    ("focus_x", "focusX"),
    ("focus_y", "focusY"),
    ("presentation", "presentation"),
    ("show_toolbar", "showToolbar"),
    ("show_tabs", "showTabs"),
    ("show_new", "showNew"),
    ("show_card_add", "showCardAdd"),
    ("show_edit", "showEdit"),
];

pub fn summary(v: &J) -> J {
    let mut out = json!({"id":v["id"],"name":v["name"],"layout":v["layout"]});
    for k in DISPLAY.iter().map(|x| x.1).chain(["preview"]) {
        if let Some(t) = v.get(k) {
            out[k] = t.clone();
        }
    }
    out
}
fn valid_ratio(value: &str) -> bool {
    if matches!(value, "auto" | "original") {
        return true;
    }
    let Some((w, h)) = value.split_once(':') else {
        return false;
    };
    if ![w, h]
        .iter()
        .all(|n| n.len() <= 4 && !n.starts_with('0') && n.bytes().all(|c| c.is_ascii_digit()))
    {
        return false;
    }
    matches!((w.parse::<u32>(),h.parse::<u32>()),(Ok(x),Ok(y)) if y<=4*x && x<=5*y)
}

pub fn display(v: &mut J, a: &J) -> Result<()> {
    if let Some(ratio) = a.get("card_ratio") {
        require(
            valid_ratio(ratio.s()),
            "Card ratio must be auto, original or W:H between 1:4 and 5:1",
        )?;
    }
    for &(field, key) in DISPLAY {
        if let Some(value) = a.get(field) {
            v[key] = value.clone();
        }
    }
    if matches!(a["preview"].s(), "none" | "content" | "cover") {
        v["preview"] = a["preview"].clone();
    }
    Ok(())
}

// Public HTTPS only. No server-side requests and no iframe until the viewer opts in.
fn design_url(url: &str) -> bool {
    static PATTERN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^https://([A-Za-z0-9.-]+)(?::443)?(?:[/?#][^\s\\\x00-\x1f\x7f]*)?$").unwrap()
    });
    let Some(c) = PATTERN.captures(url) else {
        return false;
    };
    let host = c[1].to_ascii_lowercase();
    let Some((_, suffix)) = host.rsplit_once('.') else {
        return false;
    };
    !matches!(suffix, "localhost" | "local" | "internal" | "lan" | "home")
        && suffix.bytes().all(|b| b.is_ascii_alphabetic())
        && host
            .split('.')
            .all(|s| !s.is_empty() && s.len() <= 63 && !s.starts_with('-') && !s.ends_with('-'))
}
pub fn widget(doc: &mut J, a: &J) -> Result<J> {
    let pid = a["page_id"].s();
    require(
        !page(doc, pid, true, false)?["database"].yes(),
        "Widgets belong in page bodies",
    )?;
    let embed = a["kind"] == "embed";
    require(
        a.get("url").is_some() == embed && (!embed || design_url(a["url"].s())),
        "Only embeds take a public HTTPS URL",
    )?;
    let p = &mut doc["pages"][pid];
    let mut next = block("widget", "");
    for k in ["kind", "url", "tone", "height", "caption"] {
        if let Some(x) = a.get(k) {
            next[k] = x.clone();
        }
    }
    let bid = if let Some(key) = a.get("block_id") {
        let b = p["blocks"]
            .list_mut()?
            .iter_mut()
            .find(|b| b["id"] == *key)
            .ok_or_else(|| err(404, "Block not found"))?;
        require(b["type"] == "widget", "Select an existing widget")?;
        for k in ["url", "tone", "height", "caption"] {
            b.drop_key(k);
        }
        next.drop_key("id");
        b.merge(next);
        key.clone()
    } else {
        let key = next["id"].clone();
        add(p, vec![next], "")?;
        key
    };
    p["updated"] = now().into();
    Ok(json!({"page_id":pid,"block_id":bid,"kind":a["kind"]}))
}

// Paths use outer-to-inner order. IDs remain on the original flat blocks so
// backlinks, comments, selections and concurrent text edits remain anchored.
fn columns(items: &mut [J], groups: &J) -> Result<()> {
    let positions: HashMap<_, _> = items
        .iter()
        .enumerate()
        .map(|(i, b)| (b["id"].s(), i))
        .collect();
    let mut paths = vec![Vec::<J>::new(); items.len()];
    for g in groups.items() {
        let pair = [g["left"].clone(), g["right"].clone()];
        let lanes = if let Some(arr) = g.get("lanes") {
            require(
                g.get("left").is_none() && g.get("right").is_none(),
                "Choose lanes or left/right",
            )?;
            arr.items()
        } else {
            require(
                g["left"].is_array() && g["right"].is_array(),
                "Supply lanes or left/right",
            )?;
            &pair
        };
        let weights = g
            .get("widths")
            .cloned()
            .unwrap_or_else(|| json!(vec![1; lanes.len()]));
        let sum: i64 = weights.items().iter().map(J::n).sum();
        require(
            weights.items().len() == lanes.len()
                && weights.items().iter().all(|v| v.n() * 20 >= sum),
            "Supply one weight per column (minimum 5%)",
        )?;
        let mut at = *positions
            .get(lanes[0][0].s())
            .ok_or_else(|| err(422, "Unknown column block"))?;
        let parent = paths[at].clone();
        require(
            parent.is_empty() != g["nested"].yes() && parent.len() < 3,
            "Use disjoint groups or nest inside one lane, up to three levels",
        )?;
        let gid = id();
        for (side, lane) in lanes.iter().enumerate() {
            require(
                items.get(at).is_some_and(|b| !b["depth"].yes()),
                "Keep descendants in their parent column",
            )?;
            let slot = json!({"id":gid,"side":side,"widths":weights});
            for key in lane.items() {
                require(
                    items.get(at).is_some_and(|b| b["id"] == *key) && paths[at] == parent,
                    "Columns must be contiguous inside one lane",
                )?;
                paths[at].push(slot.clone());
                at += 1;
            }
        }
        require(
            items.get(at).is_none_or(|b| !b["depth"].yes()),
            "Keep indentation groups together",
        )?;
    }
    for (b, path) in items.iter_mut().zip(paths) {
        for k in [
            "columns",
            "side",
            "columnRatio",
            "columnCount",
            "columnWidths",
            "columnPath",
        ] {
            b.drop_key(k);
        }
        if let Some(slot) = path.first() {
            b.merge(
                json!({"columns":slot["id"],"side":slot["side"],"columnWidths":slot["widths"]}),
            );
            if path.len() > 1 {
                b["columnPath"] = json!(&path[1..]);
            }
        }
    }
    Ok(())
}

pub(crate) fn change_type(b: &mut J, kind: &J) -> Result<()> {
    if b["type"] != *kind {
        require(
            !["aiSpec", "agentId", "mediaCaption"]
                .iter()
                .any(|k| b[*k].yes()),
            "Preserve special block types",
        )?;
        for key in ["emoji", "checked", "language", "closed"] {
            b.drop_key(key);
        }
        b["type"] = kind.clone();
    }
    Ok(())
}

fn style(b: &mut J, a: &J) -> Result<()> {
    require(a.entries().len() > 1, "Empty block style")?;
    if let Some(kind) = a.get("type") {
        if *kind != b["type"] {
            require(
                matches!(
                    b["type"].s(),
                    "text" | "h1" | "h2" | "h3" | "bullet" | "number" | "quote" | "callout"
                ),
                "Preserve special block types",
            )?;
            change_type(b, kind)?;
        }
    }
    if a.get("color").is_some() || a.get("background").is_some() {
        require(
            matches!(
                b["type"].s(),
                "text"
                    | "h1"
                    | "h2"
                    | "h3"
                    | "bullet"
                    | "number"
                    | "quote"
                    | "callout"
                    | "toggle"
                    | "todo"
                    | "code"
                    | "page"
                    | "link"
            ),
            "Block does not support colors",
        )?;
        if a["color"] == "default" {
            require(!a["background"].yes(), "Specify a background color")?;
            b.drop_key("color");
            b.drop_key("bg");
        } else {
            let c = a.get("color").unwrap_or(&b["color"]).clone();
            require(
                matches!(
                    c.s(),
                    "green"
                        | "blue"
                        | "purple"
                        | "yellow"
                        | "orange"
                        | "pink"
                        | "gray"
                        | "red"
                        | "brown"
                ),
                "Specify a color",
            )?;
            b["color"] = c;
            b["bg"] = a["background"].yes().into();
        }
    }
    if let Some(patch) = a.get("display") {
        require(
            b["type"] == "database" && patch.entries().keys().any(|k| k != "view_id"),
            "Choose a database view to style",
        )?;
        let v = b["views"]
            .list_mut()?
            .iter_mut()
            .find(|v| patch.get("view_id").is_none_or(|id| *id == v["id"]))
            .ok_or_else(|| err(422, "View not found"))?;
        display(v, patch)?;
    }
    for key in ["emoji", "closed", "align", "width", "href", "hide_title"] {
        if let Some(value) = a.get(key) {
            let ok = matches!(
                (key, b["type"].s()),
                ("emoji", "callout")
                    | ("closed", "toggle")
                    | ("align" | "width", "image" | "video")
                    | ("href", "image")
                    | ("hide_title", "database")
            );
            require(ok, "Unsupported field for this block")?;
            require(
                key != "href" || !value.yes() || design_url(value.s()),
                "Use a public HTTPS image link",
            )?;
            b[if key == "hide_title" {
                "hideTitle"
            } else {
                key
            }] = value.clone();
        }
    }
    Ok(())
}
pub fn format(doc: &mut J, a: &J) -> Result<J> {
    let pid = a["page_id"].s();
    let current = page(doc, pid, true, false)?;
    if let Some(keys) = a.get("primary_properties") {
        require(
            current["db"].yes(),
            "Choose a database record for property layout",
        )?;
        let db = table(doc, current["db"].s(), false)?;
        let mut seen = HashSet::new();
        let mut ordered = Vec::new();
        for key in map_strings(keys) {
            let c = &col(db, key)?["id"];
            require(
                c != "title" && seen.insert(c.s()),
                "Choose distinct non-title properties",
            )?;
            ordered.push(c.clone());
        }
        if ordered.is_empty() {
            doc["pages"][pid].drop_key("primaryProperties");
        } else {
            doc["pages"][pid]["primaryProperties"] = J::Array(ordered);
        }
    }
    let p = &mut doc["pages"][pid];
    require(
        a.entries().keys().any(|k| {
            !matches!(
                k.as_str(),
                "page_id" | "if_revision" | "request_id" | "dry_run"
            )
        }),
        "Supply layout changes",
    )?;
    require(
        !p["database"].yes() || a.get("columns").is_none() && a.get("blocks").is_none(),
        "Choose a note for block formatting",
    )?;
    for k in ["full", "small", "font", "showcase"] {
        if let Some(value) = a.get(k) {
            p[k] = value.clone();
        }
    }
    let clear = a["clear_cover"].yes();
    require(
        [
            clear,
            a.get("cover_block_id").is_some(),
            a.get("cover_preset").is_some(),
        ]
        .into_iter()
        .filter(|x| *x)
        .count()
            <= 1,
        "Choose one cover source",
    )?;
    if clear {
        p.drop_key("cover");
        p.drop_key("position");
    }
    if clear || a.get("cover_preset").is_some() {
        p.drop_key("coverMode");
    }
    if let Some(bid) = a.get("cover_block_id") {
        let b = p["blocks"]
            .items()
            .iter()
            .find(|b| b["id"] == *bid)
            .ok_or_else(|| err(404, "Block not found"))?;
        require(
            b["type"] == "image" && b["media"].yes() && !b["upload"].yes(),
            "Select a saved image from this page",
        )?;
        p["cover"] = b["media"].clone();
        p["position"] = 50.into();
    }
    if let Some(preset) = a.get("cover_preset") {
        p["cover"] = json!({"preset":preset});
        p["position"] = 50.into();
    }
    if let Some(mode) = a.get("cover_mode") {
        if mode == "auto" {
            p.drop_key("coverMode");
        } else {
            require(
                p["cover"].get("preset").is_none()
                    && (p["cover"]["asset"].yes() || p["cover"]["url"].yes()),
                "Choose an image cover first",
            )?;
            p["coverMode"] = mode.clone();
        }
    }
    if let Some(pos) = a.get("cover_position") {
        require(p["cover"].yes(), "Set a cover first")?;
        p["position"] = pos.clone();
    }
    for (input, field) in [
        ("card_focus_x", "cardFocusX"),
        ("card_focus_y", "cardFocusY"),
    ] {
        if a["clear_card_focus"].yes() {
            require(a.get(input).is_none(), "Choose focus or clear")?;
            p.drop_key(field);
        } else if let Some(value) = a.get(input) {
            p[field] = value.clone();
        }
    }
    let items = p["blocks"].list_mut()?;
    let positions: HashMap<_, _> = items
        .iter()
        .enumerate()
        .map(|(i, b)| (b["id"].s().to_owned(), i))
        .collect();
    let mut seen = HashSet::new();
    for patch in a["blocks"].items() {
        let bid = patch["block_id"].s();
        let i = *positions
            .get(bid)
            .ok_or_else(|| err(422, "Unknown block style"))?;
        require(seen.insert(bid), "Repeated block style")?;
        style(&mut items[i], patch)?;
    }
    if let Some(groups) = a.get("columns") {
        columns(items, groups)?;
    }
    p["updated"] = now().into();
    Ok(json!({"id":pid,"page_id":pid,"styled_blocks":seen.len()}))
}
