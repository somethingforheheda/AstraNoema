//! Concurrent formatting and overlapping edits are reconstructed from the
//! stored version after y_document validates and materializes native updates.
use crate::{common::*, refs};
use html5gum::Token;
use similar::{capture_diff_slices_deadline, Algorithm, DiffOp, DiffTag};
use std::time::Instant;
use yrs::{
    types::{text::YChange, Attrs},
    updates::decoder::Decode,
    Any, Doc, Out, ReadTxn, StateVector, Text, Transact, Update,
};
type Marks = std::collections::BTreeMap<String, String>;
#[derive(Default)]
struct Runs {
    chars: Vec<char>,
    marks: Vec<Arc<Marks>>,
}
pub fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}
pub fn quoted(s: &str) -> String {
    escape(s).replace('"', "&quot;").replace('\'', "&#x27;")
}
fn tags(s: &str) -> bool {
    matches!(
        s,
        "b" | "i"
            | "strong"
            | "em"
            | "s"
            | "del"
            | "strike"
            | "u"
            | "code"
            | "mark"
            | "a"
            | "span"
            | "sub"
            | "sup"
            | "kbd"
    )
}
pub fn text_of(s: &str) -> String {
    if !s.contains(['<', '&']) {
        return s.to_owned();
    }
    let mut text = String::new();
    for tok in refs::tokens(s) {
        match tok {
            Token::String(v) => text += &String::from_utf8_lossy(&v.value),
            Token::StartTag(t) if t.name.as_slice() == b"br" => text.push('\n'),
            _ => (),
        }
    }
    text
}
impl Runs {
    fn new(source: &str, plain: bool) -> Result<Self> {
        let mut out = Self::default();
        let mut active = Arc::new(Marks::new());
        if plain {
            out.push(source, &active);
            return Ok(out);
        }
        let mut stack: HashMap<String, Vec<String>> = HashMap::new();
        let mut mark_bytes = 0;
        for tok in refs::tokens(source) {
            match tok {
                Token::String(v) => out.push(&String::from_utf8_lossy(&v.value), &active),
                Token::StartTag(t) => {
                    let tag = std::str::from_utf8(&t.name).unwrap_or("");
                    if tag == "br" {
                        out.push("\n", &active);
                    }
                    if !tags(tag) || t.self_closing {
                        continue;
                    }
                    let mut attrs = String::new();
                    for (k, v) in &t.attributes {
                        let k = std::str::from_utf8(k).unwrap_or("");
                        let v = std::str::from_utf8(&v.value).unwrap_or("");
                        if v.is_empty() {
                            continue;
                        }
                        let safe = matches!(
                            k,
                            "data-ref"
                                | "data-person"
                                | "data-bl-private"
                                | "data-bl-equation"
                                | "data-mark"
                                | "class"
                        ) && v
                            .bytes()
                            .all(|x| x.is_ascii_alphanumeric() || b"_ -".contains(&x))
                            || tag == "a"
                                && k == "href"
                                && ["https://", "http://", "#/"]
                                    .iter()
                                    .any(|prefix| v.starts_with(prefix))
                            || k == "style"
                                && v.bytes().all(|x| {
                                    x.is_ascii_alphanumeric() || b"-#%(), .:;".contains(&x)
                                })
                                && !v.to_ascii_lowercase().contains("url");
                        if safe {
                            attrs += &format!(" {k}=\"{}\"", quoted(v));
                            if tag == "span" && k == "data-bl-equation" && v == "1" {
                                attrs += " contenteditable=\"false\"";
                            }
                        }
                    }
                    if attrs.is_empty() {
                        attrs.push(' ')
                    }
                    let layer = stack.entry(tag.into()).or_default();
                    layer.push(attrs);
                    ensure(layer.len() < 128, 409, "文本标记嵌套过多")?;
                    Arc::make_mut(&mut active).insert(tag.into(), layer.join("\u{1f}"));
                }
                Token::EndTag(t) => {
                    let name = std::str::from_utf8(&t.name).unwrap_or("");
                    if let Some(layer) = stack.get_mut(name) {
                        layer.pop();
                        if layer.is_empty() {
                            Arc::make_mut(&mut active).remove(name);
                        } else {
                            Arc::make_mut(&mut active).insert(name.into(), layer.join("\u{1f}"));
                        }
                    }
                }
                _ => (),
            }
            mark_bytes += active.values().map(String::len).sum::<usize>();
            ensure(mark_bytes <= 8 << 20, 409, "文本标记过多，请对照版本处理")?;
        }
        Ok(out)
    }
    fn push(&mut self, text: &str, active: &Arc<Marks>) {
        self.chars.extend(text.chars());
        self.marks.resize(self.chars.len(), active.clone());
    }
    fn end(&self, from: usize, limit: usize) -> usize {
        let mut i = from + 1;
        while i < limit && self.marks[from] == self.marks[i] {
            i += 1;
        }
        i
    }
    fn render(&self) -> String {
        let mut offset = 0;
        let mut buf = String::new();
        while offset < self.chars.len() {
            let end = self.end(offset, self.chars.len());
            emit(
                &mut buf,
                &self.chars[offset..end].iter().collect::<String>(),
                &self.marks[offset],
            );
            offset = end;
        }
        buf
    }
}
fn emit(out: &mut String, part: &str, attrs: &Marks) {
    for (name, mark) in attrs {
        for a in mark.split('\u{1f}') {
            *out += &format!("<{name}{}>", a.trim_end());
        }
    }
    *out += &escape(part).replace('\n', "<br>");
    for (name, mark) in attrs.iter().rev() {
        for _ in mark.split('\u{1f}') {
            *out += &format!("</{name}>");
        }
    }
}
fn ops(a: &[char], b: &[char]) -> Vec<DiffOp> {
    capture_diff_slices_deadline(
        Algorithm::Myers,
        a,
        b,
        Some(Instant::now() + Duration::from_millis(140)),
    )
}
fn apply(d: &Doc, bytes: &[u8]) -> Result<()> {
    let update = Update::decode_v1(bytes).map_err(|_| invalid())?;
    d.transact_mut().apply_update(update).map_err(|_| invalid())
}
fn state(d: &Doc) -> Vec<u8> {
    d.transact()
        .encode_state_as_update_v1(&StateVector::default())
}
fn fork(
    client: u64,
    snapshot: Option<&[u8]>,
    base: &Runs,
    target: &Runs,
    ops: &[DiffOp],
) -> Result<Doc> {
    let d = Doc::with_client_id(client);
    let content = d.get_or_insert_text("text");
    if let Some(bytes) = snapshot {
        apply(&d, bytes)?;
    }
    let mut offsets = vec![0u32];
    let mut n = 0;
    for c in &base.chars {
        n += c.len_utf8() as u32;
        offsets.push(n);
    }
    let mut t = d.transact_mut();
    for op in ops.iter().rev() {
        let (tag, a, b) = op.as_tag_tuple();
        if tag == DiffTag::Equal {
            let mut i = a.start;
            while i < a.end {
                let j = i - a.start + b.start;
                let mut end = i + 1;
                while end < a.end
                    && base.marks[i] == base.marks[end]
                    && target.marks[j] == target.marks[end - a.start + b.start]
                {
                    end += 1;
                }
                let before = &base.marks[i];
                let after = &target.marks[j];
                if before != after {
                    let attrs: Attrs = before
                        .keys()
                        .chain(after.keys())
                        .filter(|k| before.get(*k) != after.get(*k))
                        .map(|k| {
                            (
                                k.as_str().into(),
                                after
                                    .get(k)
                                    .map_or(Any::Null, |v| Any::String(v.as_str().into())),
                            )
                        })
                        .collect();
                    content.format(&mut t, offsets[i], offsets[end] - offsets[i], attrs);
                }
                i = end;
            }
        } else {
            let mut at = offsets[a.start];
            if !a.is_empty() {
                content.remove_range(&mut t, at, offsets[a.end] - at);
            }
            let mut i = b.start;
            while i < b.end {
                let end = target.end(i, b.end);
                let part: String = target.chars[i..end].iter().collect();
                let attrs: Attrs = target.marks[i]
                    .iter()
                    .map(|(k, v)| (k.as_str().into(), Any::String(v.as_str().into())))
                    .collect();
                content.insert_with_attributes(&mut t, at, &part, attrs);
                at += part.len() as u32;
                i = end;
            }
        }
    }
    drop(t);
    Ok(d)
}
fn concurrent(base: &str, mine: &str, theirs: &str, plain: bool) -> Result<String> {
    ensure(
        [base, mine, theirs]
            .iter()
            .all(|s| s.chars().count() < 64000),
        409,
        "文本过长，请对照版本处理",
    )?;
    let b = Runs::new(base, plain)?;
    let a = Runs::new(mine, plain)?;
    let c = Runs::new(theirs, plain)?;
    let left = ops(&b.chars, &a.chars);
    let right = ops(&b.chars, &c.chars);
    let mut cursor = 0;
    for op in &left {
        let (tag, r, inserted) = op.as_tag_tuple();
        if tag == DiffTag::Equal || r.is_empty() {
            continue;
        }
        while cursor < right.len() && right[cursor].old_range().end <= r.start {
            cursor += 1;
        }
        for other in &right[cursor..] {
            let (t, old, ins) = other.as_tag_tuple();
            if old.start >= r.end {
                break;
            }
            if t != DiffTag::Equal && !old.is_empty() && (!inserted.is_empty() || !ins.is_empty()) {
                return Err(err(409, "同一段文字有两份修改，请对照后再保存"));
            }
        }
    }
    let original = fork(2, None, &Runs::default(), &b, &ops(&[], &b.chars))?;
    let snapshot = state(&original);
    let user = fork(4, Some(&snapshot), &b, &a, &left)?;
    let other = fork(3, Some(&snapshot), &b, &c, &right)?;
    apply(&user, &state(&other))?;
    let content = user.get_or_insert_text("text");
    let mut text = String::new();
    for diff in content.diff(&user.transact(), YChange::identity) {
        if let Out::Any(Any::String(part)) = diff.insert {
            if plain {
                text += &part;
                continue;
            }
            let mut marks = Marks::new();
            if let Some(attrs) = diff.attributes {
                for (k, v) in *attrs {
                    if let Any::String(x) = v {
                        marks.insert(k.to_string(), x.to_string());
                    }
                }
            }
            emit(&mut text, &part, &marks);
        }
    }
    Ok(text)
}
pub fn locate(body: &str, quote: &str, pos: Option<usize>) -> Option<usize> {
    if quote.is_empty() {
        return None;
    }
    if let Some(i) = pos {
        if body.chars().count() >= i
            && body
                .chars()
                .skip(i)
                .take(quote.chars().count())
                .eq(quote.chars())
        {
            return Some(i);
        }
    }
    let first = body.find(quote)?;
    let next = first + quote.chars().next()?.len_utf8();
    if body[next..].contains(quote) {
        None
    } else {
        Some(body[..first].chars().count())
    }
}
pub fn shift(old: &str, new: &str, pos: Option<usize>, quote: &str) -> Option<usize> {
    let start = pos?;
    let end = start.checked_add(quote.chars().count())?;
    let a: Vec<_> = old.chars().collect();
    let b: Vec<_> = new.chars().collect();
    if !a.get(start..end)?.iter().copied().eq(quote.chars()) {
        return None;
    }
    if b.starts_with(&a) || a.starts_with(&b) && b.len() >= end {
        return Some(start);
    }
    let moved = start
        .checked_add(b.len())
        .and_then(|i| i.checked_sub(a.len()));
    if a.ends_with(&b) || b.ends_with(&a) {
        return moved.filter(|&i| b[i..].starts_with(&a[start..end]));
    }
    if b.starts_with(&a[..end]) {
        return Some(start);
    }
    if let Some(at) = moved.filter(|&i| b[i..] == a[start..]) {
        return Some(at);
    }
    if a.len().max(b.len()) > 200000 {
        return None;
    }
    for op in ops(&a, &b) {
        let (tag, from, to) = op.as_tag_tuple();
        if tag == DiffTag::Equal && from.start <= start && end <= from.end {
            return Some(to.start + start - from.start);
        }
    }
    None
}
pub fn revise(source: &str, edits: &[(String, String, Option<usize>)]) -> Result<String> {
    let mut original = Runs::new(source, false)?;
    let body: String = original.chars.iter().collect();
    let mut swaps = Vec::new();
    for (quote, replacement, pos) in edits {
        let at = locate(&body, quote, *pos)
            .filter(|i| pos.is_none_or(|v| v == *i))
            .ok_or_else(|| err(409, "原文已变化或选区不唯一"))?;
        swaps.push((at, at + quote.chars().count(), replacement));
    }
    swaps.sort_unstable();
    let mut edge = original.chars.len();
    for (start, end, value) in swaps.into_iter().rev() {
        ensure(end <= edge, 409, "多条建议修改了同一处文字，请逐条处理")?;
        edge = start;
        let mut attrs = (*original.marks[start]).clone();
        for mark in &original.marks[start + 1..end] {
            attrs.retain(|k, v| {
                let Some(other) = mark.get(k) else {
                    return false;
                };
                let prefix = v
                    .split('\u{1f}')
                    .zip(other.split('\u{1f}'))
                    .take_while(|(x, y)| x == y)
                    .map(|(x, _)| x)
                    .collect::<Vec<_>>()
                    .join("\u{1f}");
                *v = prefix;
                !v.is_empty()
            });
        }
        original.chars.splice(start..end, value.chars());
        original.marks.splice(
            start..end,
            std::iter::repeat_n(Arc::new(attrs), value.chars().count()),
        );
    }
    Ok(original.render())
}
fn same_lane(a: &J, b: &J) -> bool {
    a["type"] == "text"
        && b["type"] == "text"
        && a["columns"] == b["columns"]
        && a["side"].n() == b["side"].n()
        && a["depth"].n() == b["depth"].n()
        && a["columnPath"]
            .items()
            .iter()
            .map(|s| (&s["id"], &s["side"]))
            .eq(b["columnPath"]
                .items()
                .iter()
                .map(|s| (&s["id"], &s["side"])))
}
pub struct QuotePart<'a> {
    pub bid: &'a str,
    pub offset: usize,
    pub length: usize,
}
// A split quote keeps one logical start. Only follow text in consecutive
// paragraphs of the same lane, never search nearby for a matching suffix.
pub fn quote_parts<'a>(
    blocks: &'a [J],
    index: usize,
    mut start: usize,
    quote: &str,
) -> Option<Vec<QuotePart<'a>>> {
    let mut parts = vec![];
    let mut rest = quote.chars().peekable();
    let first = blocks.get(index)?;
    for b in blocks[index..].iter().take(64) {
        let mut length = 0;
        for ch in text_of(b["html"].s()).chars().skip(start) {
            if rest.peek().is_none() {
                break;
            }
            if rest.next()? != ch {
                return None;
            }
            length += 1;
        }
        let done = rest.peek().is_none();
        if length == 0 || (!parts.is_empty() || !done) && !same_lane(first, b) {
            return None;
        }
        parts.push(QuotePart {
            bid: b["id"].s(),
            offset: start,
            length,
        });
        if done {
            return Some(parts);
        }
        start = 0;
    }
    None
}

#[derive(Default)]
struct Boundary<'a> {
    split: bool,
    run: Vec<(&'a str, usize)>,
}
impl<'a> Boundary<'a> {
    // Prove one lossless split or join from persistent ID order and exact text.
    fn detect(old: &'a [J], new: &'a [J]) -> Option<Self> {
        let delta = old.len().abs_diff(new.len());
        if !(1..64).contains(&delta) {
            return None;
        }
        let split = old.len() < new.len();
        let (short, long) = if split { (old, new) } else { (new, old) };
        let edge = short
            .iter()
            .zip(long)
            .take_while(|(a, b)| a["id"] == b["id"])
            .count();
        if edge == 0
            || short[edge..]
                .iter()
                .zip(&long[edge + delta..])
                .any(|(a, b)| a["id"] != b["id"])
        {
            return None;
        }
        let block = &short[edge - 1];
        let mut run = vec![];
        let mut joined = String::new();
        for b in &long[edge - 1..edge + delta] {
            if !same_lane(block, b) {
                return None;
            }
            let text = text_of(b["html"].s());
            run.push((b["id"].s(), text.chars().count()));
            joined.push_str(&text);
        }
        (joined == text_of(block["html"].s())).then_some(Self { split, run })
    }
    fn contains(&self, bid: &str) -> bool {
        self.run.iter().any(|(id, _)| *id == bid)
    }
    fn translate(&self, bid: &str, mut pos: usize) -> Option<(&'a str, usize)> {
        for &(id, size) in &self.run {
            if self.split {
                if pos < size {
                    return Some((id, pos));
                }
                pos -= size;
            } else {
                if id == bid {
                    return Some((self.run[0].0, pos));
                }
                pos += size;
            }
        }
        None
    }
    fn lineage(&self, parts: &[QuotePart<'a>]) -> Vec<&'a str> {
        let mut ids: Vec<_> = parts
            .iter()
            .map(|p| {
                if self.contains(p.bid) {
                    self.run[0].0
                } else {
                    p.bid
                }
            })
            .collect();
        ids.dedup();
        ids
    }
}
pub fn anchors(db: &Db, pid: &str, old: &J, new: &J) -> Result<()> {
    let before = old["blocks"].items();
    let after = new["blocks"].items();
    let rows = all(
        db,
        "SELECT a.cid,a.bid,a.pos,d.quote,d.proposal FROM anchors a JOIN discussion d ON d.id=a.cid
         WHERE a.pid=? AND (a.pos IS NOT NULL OR ?)",
        params![pid, before.len() > after.len()],
    )?;
    if rows.is_empty() {
        return Ok(());
    }
    let first: HashMap<_, _> = before
        .iter()
        .enumerate()
        .map(|(i, b)| (b["id"].s(), i))
        .collect();
    let last: HashMap<_, _> = after
        .iter()
        .enumerate()
        .map(|(i, b)| (b["id"].s(), i))
        .collect();
    let change = Boundary::detect(before, after).unwrap_or_default();
    for r in &rows {
        let bid = r["bid"].s();
        let start = r["pos"].as_u64().map(|n| n as usize);
        let quote = r["quote"].s();
        let follow = || {
            let Some(start) = start else {
                // A proven join can move any detached thread to its surviving
                // block. Neither a quote nor a suggestion regains a position.
                return (!change.split && change.contains(bid)).then(|| (change.run[0].0, None));
            };
            let i = *first.get(bid)?;
            let parts = quote_parts(before, i, start, quote)?;
            let (target, pos) = if change.contains(bid) {
                change.translate(bid, start)?
            } else {
                let j = *last.get(bid)?;
                let old = text_of(before[i]["html"].s());
                let new = text_of(after[j]["html"].s());
                // Do not transfer a truncated repeated suffix to the same
                // phrase in the surviving prefix after an unproven split.
                if old.starts_with(&new) && start + parts[0].length > new.chars().count() {
                    return None;
                }
                let prefix: String = quote.chars().take(parts[0].length).collect();
                (bid, shift(&old, &new, Some(start), &prefix)?)
            };
            let j = *last.get(target)?;
            let moved = quote_parts(after, j, pos, quote)?;
            // Do not inherit annotations from an identical but unrelated paragraph.
            if change.lineage(&parts) != change.lineage(&moved) {
                return None;
            }
            if (parts.len() > 1 || moved.len() > 1 || before[i]["html"] != after[j]["html"])
                && refs::quote_references(&before[i..], &parts)?
                    != refs::quote_references(&after[j..], &moved)?
            {
                return None;
            }
            // Follow the discussion, but expire suggestions that changed blocks.
            let keep = !r["proposal"].yes() || (target == bid && moved.len() == 1);
            Some((target, keep.then_some(pos)))
        };
        let (target, pos) = follow().unwrap_or((bid, None));
        if target != bid {
            db.execute(
                "UPDATE discussion SET bid=? WHERE pid=? AND (id=? OR (parent=? AND quote=''))",
                params![target, pid, r["cid"].s(), r["cid"].s()],
            )?;
        }
        if target != bid || pos != start {
            db.execute(
                "UPDATE anchors SET bid=?,pos=? WHERE cid=?",
                params![target, pos, r["cid"].s()],
            )?;
        }
    }
    Ok(())
}

fn order(old: &[String], mine: &[String], theirs: &[String]) -> Result<Vec<String>> {
    fn shape(v: &[String]) -> J {
        json!({"blocks":v.iter().map(|id|json!({"id":id})).collect::<Vec<_>>()})
    }
    let (v, _) = boundless_core::ai_boundary::merge_page_three_way(
        "",
        &shape(old),
        &shape(theirs),
        &shape(mine),
    )
    .map_err(|_| err(409, "内容顺序同时被修改"))?;
    Ok(v["blocks"]
        .items()
        .iter()
        .map(|b| b["id"].s().to_owned())
        .collect())
}
fn conflict_at(path: &[&str]) -> Problem {
    let mut p = err(409, "这里也被其他人改过，请对照后再保存");
    p.1["path"] = path.join(".").into();
    p
}
fn with_path(path: &[&str], mut p: Problem) -> Problem {
    if p.0 == 409 && p.1.get("path").is_none() {
        p.1["path"] = path.join(".").into();
    }
    p
}
fn date_value(v: &J) -> bool {
    v.get("start").is_some_and(J::is_string)
        && v.get("end").is_none_or(J::is_string)
        && v.entries()
            .keys()
            .all(|k| matches!(k.as_str(), "start" | "end"))
}
// Simple table cells have coordinates but no independent IDs. Keep edits
// to different cells only when all three grids have the same shape and spans.
fn table_cells(blocks: [&J; 3], path: &[&str]) -> Result<J> {
    let [base, mine, theirs] = blocks.map(|b| &b["cells"]);
    let height = base.items().len();
    let width = base[0].items().len();
    if height == 0
        || width == 0
        || blocks.iter().any(|b| {
            let rows = b["cells"].items();
            b["merges"].items() != blocks[0]["merges"].items()
                || rows.len() != height
                || rows
                    .iter()
                    .any(|r| r.items().len() != width || !r.items().iter().all(J::is_string))
        })
    {
        return Err(conflict_at(path));
    }
    let mut cells = theirs.clone();
    for (y, row) in mine.items().iter().enumerate() {
        for (x, local) in row.items().iter().enumerate() {
            let old = &base[y][x];
            let other = &theirs[y][x];
            if local != old && local != other {
                if other != old {
                    let (r, c) = (y.to_string(), x.to_string());
                    let mut location = path.to_vec();
                    location.extend([r.as_str(), c.as_str()]);
                    return Err(conflict_at(&location));
                }
                cells[y][x] = local.clone();
            }
        }
    }
    Ok(cells)
}

fn column_sides(blocks: &[J]) -> HashMap<&str, u8> {
    let mut sides = HashMap::new();
    for block in blocks.iter().filter(|b| b["columns"].is_string()) {
        let top = (block["columns"].s(), &block["side"]);
        let nested = block["columnPath"]
            .items()
            .iter()
            .map(|p| (p["id"].s(), &p["side"]));
        for (id, side) in std::iter::once(top).chain(nested) {
            let n = if side.is_null() {
                0
            } else {
                side.as_i64().unwrap_or(-1)
            };
            if !id.is_empty() && (0..6).contains(&n) {
                *sides.entry(id).or_default() |= 1u8 << n;
            }
        }
    }
    sides
}

// A concurrent insert can retain the ID of a lane the other editor removed.
// Collapse only newly one-sided groups and promote surviving nested levels.
fn collapse_lanes(original: &[J], blocks: &mut [J]) {
    let old = column_sides(original);
    if old.is_empty() {
        return;
    }
    let sides = column_sides(blocks);
    let mut collapsed = HashSet::new();
    for (id, mask) in old {
        if mask.count_ones() > 1 && sides.get(id).is_some_and(|s| s.count_ones() == 1) {
            collapsed.insert(id);
        }
    }
    if collapsed.is_empty() {
        return;
    }
    for block in blocks.iter_mut().filter(|b| b["columns"].is_string()) {
        if block
            .get("columnPath")
            .is_some_and(|p| !p.is_array() || p.items().iter().any(|s| !s["id"].is_string()))
        {
            continue;
        }
        let outer = collapsed.contains(block["columns"].s());
        let nested = block["columnPath"].items();
        if !outer && !nested.iter().any(|slot| collapsed.contains(slot["id"].s())) {
            continue;
        }
        let mut kept: Vec<J> = nested
            .iter()
            .filter(|slot| !collapsed.contains(slot["id"].s()))
            .cloned()
            .collect();
        block.drop_key("columnPath");
        if outer {
            for k in [
                "columns",
                "side",
                "columnWidths",
                "columnCount",
                "columnRatio",
            ] {
                block.drop_key(k);
            }
            if !kept.is_empty() {
                let slot = kept.remove(0);
                block["columns"] = slot["id"].clone();
                block["side"] = slot.get("side").cloned().unwrap_or_else(|| json!(0));
                if let Some(widths) = slot.get("widths") {
                    block["columnWidths"] = widths.clone();
                }
            }
        }
        if !kept.is_empty() {
            block["columnPath"] = J::Array(kept);
        }
    }
}
fn combine<'a>(
    base: Option<&'a J>,
    mine: Option<&'a J>,
    theirs: Option<&'a J>,
    path: &mut Vec<&'a str>,
    depth: u8,
) -> Result<Option<J>> {
    if mine == theirs || base == theirs {
        return Ok(mine.cloned());
    }
    if mine == base {
        return Ok(theirs.cloned());
    }
    let (Some(a), Some(b), Some(c)) = (base, mine, theirs) else {
        return Err(conflict_at(path));
    };
    if depth > 65 {
        return Err(conflict_at(path));
    }
    let key = path.last().copied().unwrap_or("");
    let values = [a, b, c];
    if matches!(key, "updated" | "seq") && !a.is_boolean() && b.is_i64() && c.is_i64() {
        return Ok(Some(J::from(b.n().max(c.n()))));
    }
    if matches!(key, "html" | "title") && values.iter().all(|v| v.is_string()) {
        return Ok(Some(
            concurrent(a.s(), b.s(), c.s(), key == "title")
                .map_err(|p| with_path(path, p))?
                .into(),
        ));
    }
    if values.iter().all(|v| v.is_object()) {
        // A date property is one edit. Independently taking each endpoint
        // can turn two valid ranges into an inverted interval.
        if matches!(path.as_slice(), [.., "props", _]) && values.into_iter().all(date_value) {
            return Err(conflict_at(path));
        }
        let table = matches!(path.as_slice(), ["blocks", "items", _])
            && values.iter().all(|b| b["type"] == "table");
        let mut out = json!({});
        let mut seen = HashSet::new();
        for k in [c, b, a].iter().flat_map(|v| v.entries().keys()) {
            if seen.insert(k) {
                path.push(k.as_str());
                let res = if table
                    && k == "cells"
                    && a.get(k) != b.get(k)
                    && a.get(k) != c.get(k)
                    && b.get(k) != c.get(k)
                {
                    table_cells(values, path).map(Some)
                } else {
                    combine(a.get(k), b.get(k), c.get(k), path, depth + 1)
                };
                path.pop();
                if let Some(v) = res? {
                    out[k] = v;
                }
            }
        }
        return Ok(Some(out));
    }
    if values.iter().all(|v| v.is_array()) {
        if values
            .iter()
            .all(|v| v.items().iter().all(|x| ident(x["id"].s())))
        {
            let [x, y, z] = values.map(|v| {
                v.items()
                    .iter()
                    .map(|r| (r["id"].s(), r))
                    .collect::<indexmap::IndexMap<_, _>>()
            });
            if x.len() != a.items().len()
                || y.len() != b.items().len()
                || z.len() != c.items().len()
            {
                return Err(conflict_at(path));
            }
            let mut merged = HashMap::new();
            let mut seen = HashSet::new();
            path.push("items");
            for k in z.keys().chain(y.keys()).chain(x.keys()) {
                if seen.insert(*k) {
                    path.push(k);
                    let res = combine(
                        x.get(k).copied(),
                        y.get(k).copied(),
                        z.get(k).copied(),
                        path,
                        depth + 1,
                    );
                    path.pop();
                    if let Some(item) = res? {
                        merged.insert(*k, item);
                    }
                }
            }
            path.pop();
            let [a, b, c] = [x, y, z].map(|m| {
                m.keys()
                    .filter(|k| merged.contains_key(**k))
                    .map(|k| k.to_string())
                    .collect::<Vec<_>>()
            });
            let ids = order(&a, &b, &c).map_err(|p| with_path(path, p))?;
            ensure(ids.len() == merged.len(), 409, "内容顺序同时被修改")
                .map_err(|p| with_path(path, p))?;
            let mut ordered = ids
                .iter()
                .map(|k| merged.remove(k.as_str()).ok_or_else(|| conflict_at(path)))
                .collect::<Result<Vec<_>>>()?;
            if path.as_slice() == ["blocks"] {
                collapse_lanes(values[0].items(), &mut ordered);
            }
            return Ok(Some(J::Array(ordered)));
        }
        if matches!(
            key,
            "order" | "templates" | "favorites" | "columnOrder" | "hidden"
        ) && values
            .iter()
            .all(|v| v.items().iter().all(|x| ident(x.s())))
        {
            let orig = string_set(a);
            let one = string_set(b);
            let two = string_set(c);
            let [a, b, c] = values.map(|v| {
                map_strings(v)
                    .filter(|k| !orig.contains(k) || one.contains(k) && two.contains(k))
                    .map(str::to_owned)
                    .collect::<Vec<_>>()
            });
            return Ok(Some(json!(
                order(&a, &b, &c).map_err(|p| with_path(path, p))?
            )));
        }
    }
    Err(conflict_at(path))
}
pub fn merge(a: &J, b: &J, c: &J) -> Result<J> {
    let mut path = Vec::new();
    combine(Some(a), Some(b), Some(c), &mut path, 0)?.ok_or_else(invalid)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn table_merges_by_coordinate_only_for_unchanged_structure() {
        let page = |rows: J| json!({"blocks":[{"id":"t","type":"table","cells":rows}]});
        let a = page(json!([["x", "y"], ["a", "b"]]));
        let b = page(json!([["<b>L</b>", "y"], ["a", "b"]]));
        let c = page(json!([["x", "y"], ["a", "R"]]));
        let expected = page(json!([["<b>L</b>", "y"], ["a", "R"]]));
        assert_eq!(merge(&a, &b, &c).unwrap(), expected);
        assert_eq!(merge(&a, &c, &b).unwrap(), expected);
        let both = page(json!([["R", "y"], ["a", "b"]]));
        assert_eq!(
            merge(&a, &b, &both).unwrap_err().1["path"],
            "blocks.items.t.cells.0.0"
        );
        let resized = page(json!([["x", "y"]]));
        assert_eq!(
            merge(&a, &b, &resized).unwrap_err().1["path"],
            "blocks.items.t.cells"
        );
        let mut merged = c.clone();
        merged["blocks"][0]["merges"] = json!([{"top":0,"bottom":0,"left":0,"right":1}]);
        assert_eq!(merge(&a, &b, &merged).unwrap_err().0, 409);
    }

    #[test]
    fn flatten_only_newly_orphaned_lanes_and_keep_nested_widths() {
        let a = json!({"blocks":[{"id":"a","columns":"outer","side":0},{"id":"b","columns":"outer","side":1}]});
        let b = json!({"blocks":[{"id":"a"}]});
        let c = json!({"blocks":[a["blocks"][0],
            {"id":"c","columns":"outer","side":0,"columnRatio":25,"html":"keep"},
            {"id":"d","columns":"outer","side":0,"columnPath":[{"id":"inner","side":0,"widths":[1,2]}]},
            {"id":"e","columns":"outer","side":0,"columnPath":[{"id":"inner","side":1,"widths":[1,2]}]},
            a["blocks"][1]]});
        let expected = json!({"blocks":[{"id":"a"},{"id":"c","html":"keep"},
            {"id":"d","columns":"inner","side":0,"columnWidths":[1,2]},
            {"id":"e","columns":"inner","side":1,"columnWidths":[1,2]}]});
        assert_eq!(merge(&a, &b, &c).unwrap(), expected);
        assert_eq!(merge(&a, &c, &b).unwrap(), expected);
    }

    #[test]
    fn equation_boundary_survives_a_concurrent_text_edit() {
        let eq = r#"<span data-bl-equation="1" contenteditable="false">\frac{a}{b}</span>"#;
        let base = format!("left {eq} right");
        let next = concurrent(&base, &format!("A{base}"), &format!("{base}B"), false).unwrap();
        assert_eq!(next, format!("A{base}B"));
        let plain = Runs::new(r#"<span contenteditable="false">ordinary</span>"#, false)
            .unwrap()
            .render();
        assert!(!plain.contains("contenteditable"));
    }

    #[test]
    fn opposing_date_edits_conflict_without_blocking_independent_columns() {
        let base = json!({"props":{"due":{"start":"2026-06-10","end":"2026-06-15"},"note":""}});
        let mut left = base.clone();
        let mut right = base.clone();
        let mut note = base.clone();
        left["props"]["due"]["start"] = "2026-06-14".into();
        right["props"]["due"]["end"] = "2026-06-12".into();
        note["props"]["note"] = "other".into();
        let merged = merge(&base, &left, &note).unwrap();
        assert_eq!(merged["props"]["due"], left["props"]["due"]);
        assert_eq!(merged["props"]["note"], "other");
        assert_eq!(merge(&base, &left, &left).unwrap(), left);
        for (local, remote) in [(&left, &right), (&right, &left)] {
            let conflict = merge(&base, local, remote).unwrap_err();
            assert_eq!(conflict.0, 409);
            assert_eq!(conflict.1["path"], "props.due");
        }
    }

    #[test]
    fn nested_spans_and_hidden_chart_inputs() {
        let base = r#"<span data-mark="red" class="color-red fg-mark">外层 <span data-mark="yellow" class="color-yellow bg-mark">内层</span> 后半段</span>"#;
        let merged = concurrent(
            base,
            &base.replace("外层", "外层A"),
            &base.replace("后半段", "后半段B"),
            false,
        )
        .unwrap();
        assert!(merged.contains("外层A ") && merged.contains("后半段B</span>"));
        assert!(
            merged.contains("color-yellow bg-mark")
                && merged.matches("color-red fg-mark").count() >= 2
        );
        let revised = revise(base, &[("内层".into(), "新内层".into(), None)]).unwrap();
        assert!(revised.contains("color-yellow bg-mark") && revised.contains("后半段</span>"));
        let cross = revise(base, &[("外层 内层".into(), "合并词".into(), None)]).unwrap();
        assert!(
            cross.contains("合并词")
                && cross.contains("后半段")
                && cross.contains("color-red fg-mark")
        );
        let mut view = json!({"layout":"chart","group":"visible","subGroup":"hidden","chartValue":"hidden","chartAgg":"avg","widths":{"hidden":120}});
        crate::projection::safe_view(&mut view, &HashSet::from(["hidden"]));
        assert_eq!(
            view,
            json!({"layout":"chart","group":"visible","widths":{}})
        );
    }
    #[test]
    fn merge_text() {
        assert_eq!(
            concurrent("中文", "🌱中文", "中文🍐", false).unwrap(),
            "🌱中文🍐"
        );
        assert!(concurrent("中文", "<b>中文</b>", "中文啊", false)
            .unwrap()
            .starts_with("<b>中"));
        assert_eq!(concurrent("A中B", "AxB", "AyB", false).unwrap_err().0, 409);
        assert_eq!(shift("🌱abc", "🌱中abc", Some(2), "bc"), Some(3));
    }
    #[test]
    fn order_uses_same_rules_as_personal() {
        let p = |s: &str| json!({"blocks":s.chars().map(|c|json!({"id":c.to_string()})).collect::<Vec<_>>()});
        assert_eq!(merge(&p("ABC"), &p("AC"), &p("CAB")).unwrap(), p("CA"));
        assert_eq!(
            merge(&p("ABC"), &p("AXYBC"), &p("CAB")).unwrap(),
            p("CAXYB")
        );
        assert_eq!(merge(&p("ABC"), &p("ABCX"), &p("BAC")).unwrap(), p("BACX"));
        let split = merge(&p("ABC"), &p("AXBC"), &p("BAC")).unwrap_err();
        assert_eq!(split.0, 409);
        assert_eq!(split.1["path"], "blocks");
        assert_eq!(
            merge(&p("ABC"), &p("XABC"), &p("CAB")).unwrap_err().1["path"],
            "blocks"
        );
        assert_eq!(
            merge(&p("ABC"), &p("ABCX"), &p("CAB")).unwrap_err().1["path"],
            "blocks"
        );
        assert!(merge(&p("ABC"), &p("ACB"), &p("BAC")).is_err());
        // Same-slot concurrent insertions deterministically place theirs before mine.
        assert_eq!(merge(&p("A"), &p("XA"), &p("YA")).unwrap(), p("YXA"));
        assert_eq!(merge(&p("AB"), &p("AXB"), &p("AYB")).unwrap(), p("AYXB"));
        assert_eq!(merge(&p("A"), &p("AX"), &p("AY")).unwrap(), p("AYX"));
    }
    #[test]
    fn conflict_paths_match_full_dot_notation() {
        let props_err = merge(
            &json!({"props": {"col_tag": "base"}}),
            &json!({"props": {"col_tag": "mine"}}),
            &json!({"props": {"col_tag": "theirs"}}),
        )
        .unwrap_err();
        assert_eq!(props_err.0, 409);
        assert_eq!(props_err.1["path"], "props.col_tag");

        let title_err = merge(
            &json!({"title": "Base"}),
            &json!({"title": "Mine"}),
            &json!({"title": "Theirs"}),
        )
        .unwrap_err();
        assert_eq!(title_err.0, 409);
        assert_eq!(title_err.1["path"], "title");

        let html_err = merge(
            &json!({"blocks": [{"id": "b1", "html": "Base"}]}),
            &json!({"blocks": [{"id": "b1", "html": "Mine"}]}),
            &json!({"blocks": [{"id": "b1", "html": "Theirs"}]}),
        )
        .unwrap_err();
        assert_eq!(html_err.0, 409);
        assert_eq!(html_err.1["path"], "blocks.items.b1.html");

        let block_field_err = merge(
            &json!({"blocks": [{"id": "b1", "type": "todo", "checked": false}]}),
            &json!({"blocks": [{"id": "b1", "type": "todo", "checked": true}]}),
            &json!({"blocks": [{"id": "b1", "type": "todo", "checked": "x"}]}),
        )
        .unwrap_err();
        assert_eq!(block_field_err.0, 409);
        assert_eq!(block_field_err.1["path"], "blocks.items.b1.checked");

        let del_edit_err = merge(
            &json!({"blocks": [{"id": "b1", "html": "Base"}]}),
            &json!({"blocks": []}),
            &json!({"blocks": [{"id": "b1", "html": "Edited"}]}),
        )
        .unwrap_err();
        assert_eq!(del_edit_err.0, 409);
        assert_eq!(del_edit_err.1["path"], "blocks.items.b1");

        let order_err = merge(
            &json!({"order": ["r1", "r2", "r3"]}),
            &json!({"order": ["r1", "r4", "r2", "r3"]}),
            &json!({"order": ["r2", "r1", "r3"]}),
        )
        .unwrap_err();
        assert_eq!(order_err.0, 409);
        assert_eq!(order_err.1["path"], "order");
    }
}
