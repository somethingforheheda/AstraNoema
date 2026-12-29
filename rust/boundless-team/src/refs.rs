//! Redact inaccessible inline references and reconstruct only the original
//! server-side markup on write. The client never sees a private identifier.
use crate::{common::*, scope::Scope};
use html5gum::{DefaultEmitter, StartTag, Token, Tokenizer};
use std::ops::Range;
pub const MARK: &str = "data-bl-private";
const PROTECTED: &str = "受保护的引用已变化，请保留原位置并刷新后重试";
pub fn attr<'a>(t: &'a StartTag<usize>, k: &str) -> &'a str {
    t.attributes
        .get(k.as_bytes())
        .and_then(|v| std::str::from_utf8(&v.value).ok())
        .unwrap_or("")
}
pub fn tokens(source: &str) -> impl Iterator<Item = Token<usize>> + '_ {
    Tokenizer::new_with_emitter(source, DefaultEmitter::<usize>::new_with_span()).flatten()
}
fn spans(
    source: &str,
    allowed: Option<&dyn Fn(&str) -> bool>,
    public: bool,
) -> Result<Vec<(Range<usize>, String)>> {
    let mut out = Vec::new();
    if !source.contains('<') {
        return Ok(out);
    }
    let mut tag = String::new();
    let mut at = 0;
    let mut depth = 0;
    let mut label = String::new();
    for tok in tokens(source) {
        match tok {
            Token::StartTag(t) => {
                let name = std::str::from_utf8(&t.name).unwrap_or("");
                if depth > 0 {
                    if name == tag && !t.self_closing {
                        depth += 1
                    }
                    continue;
                }
                if let Some(can) = allowed {
                    match name {
                        "a" => {
                            let to = attr(&t, "href")
                                .strip_prefix("#/")
                                .map(|s| s.split('?').next().unwrap_or(""))
                                .unwrap_or_else(|| attr(&t, "data-ref"));
                            if to.is_empty() || can(to) {
                                continue;
                            }
                            label = "无权限的页面".into();
                        }
                        "span" if public && !attr(&t, "data-person").is_empty() => {
                            label = "工作区成员".into()
                        }
                        _ => continue,
                    }
                } else if name == "span" && t.attributes.contains_key(MARK.as_bytes()) {
                    label = attr(&t, MARK).to_string();
                } else {
                    continue;
                }
                tag = name.to_string();
                at = t.span.start;
                depth = 1;
                if t.self_closing {
                    out.push((at..t.span.end, label.clone()));
                    depth = 0;
                }
            }
            Token::EndTag(t) if depth > 0 && t.name.as_slice() == tag.as_bytes() => {
                depth -= 1;
                if depth == 0 {
                    out.push((at..t.span.end, label.clone()));
                }
            }
            _ => (),
        }
    }
    if depth > 0 {
        out.push((at..source.len(), label));
    }
    let mut last = 0;
    for (r, _) in &out {
        ensure(
            r.start >= last && source.get(r.clone()).is_some_and(|x| x.starts_with('<')),
            409,
            PROTECTED,
        )?;
        last = r.end;
    }
    Ok(out)
}
// A deleted page link must not donate a discussion to a surviving copy of
// its label. Compare the exact overlapping references relative to the quote,
// irrespective of the current writer's ability to open those references.
pub(crate) fn quote_references<'a>(
    blocks: &'a [J],
    parts: &[crate::rich::QuotePart<'_>],
) -> Option<Vec<(i64, &'a str)>> {
    use crate::rich::text_of;
    let mut found = vec![];
    let mut consumed = 0_i64;
    for (b, part) in blocks.iter().zip(parts) {
        let html = b["html"].s();
        if html.contains('<') {
            let mut byte = 0;
            let mut at = 0;
            for (r, _) in spans(html, Some(&|_| false), true).ok()? {
                at += text_of(html.get(byte..r.start)?).chars().count();
                if at >= part.offset + part.length {
                    break;
                }
                let carrier = html.get(r.clone())?;
                let end = at + text_of(carrier).chars().count();
                if end > part.offset {
                    found.push((consumed + at as i64 - part.offset as i64, carrier));
                }
                at = end;
                byte = r.end;
            }
        }
        consumed += part.length as i64;
    }
    Some(found)
}

// Only a complete quote inside a single unchanged run can cross a projection
// boundary. A hidden label and its placeholder may even be identical.
pub(crate) fn quote_offset(
    s: &Scope,
    html: &str,
    mut visible: &str,
    start: usize,
    quote: &str,
    from_visible: bool,
) -> Option<usize> {
    use crate::rich::text_of;
    let hidden = spans(html, Some(&|id| s.role(id) > 0), s.u.public()).ok()?;
    if hidden.is_empty() || html.to_ascii_lowercase().contains(MARK) || quote.is_empty() {
        return None;
    }
    let body = text_of(html);
    let mut raw = body.as_str();
    let (mut previous, mut raw_at, mut shown_at) = (0, 0, 0);
    let mut selected = None;
    let end = html.len();
    for (range, label) in hidden
        .into_iter()
        .chain(std::iter::once((end..end, String::new())))
    {
        let common = text_of(html.get(previous..range.start)?);
        let protected = text_of(html.get(range.clone())?);
        raw = raw.strip_prefix(&common)?.strip_prefix(&protected)?;
        visible = visible.strip_prefix(&common)?.strip_prefix(&label)?;
        let size = common.chars().count();
        let (from, to) = if from_visible {
            (shown_at, raw_at)
        } else {
            (raw_at, shown_at)
        };
        if (from..from + size).contains(&start) {
            let local = start - from;
            if !common
                .chars()
                .skip(local)
                .take(quote.chars().count())
                .eq(quote.chars())
            {
                return None;
            }
            selected = Some(to + local);
        }
        previous = range.end;
        raw_at += size + protected.chars().count();
        shown_at += size + label.chars().count();
    }
    // Segments must reproduce both actual texts, including entities and BRs.
    if raw.is_empty() && visible.is_empty() {
        selected
    } else {
        None
    }
}

fn redact(v: &mut J, can: &dyn Fn(&str) -> bool, public: bool) -> Result<()> {
    let src = v.s();
    let hidden = spans(src, Some(can), public)?;
    if hidden.is_empty() {
        return Ok(());
    }
    let mut result = String::new();
    let mut n = 0;
    for (i, (r, label)) in hidden.iter().enumerate() {
        result += &src[n..r.start];
        result += &format!(r#"<span data-bl-private="{i}" contenteditable="false">{label}</span>"#);
        n = r.end;
    }
    result += &src[n..];
    *v = J::String(result);
    Ok(())
}
pub fn project(b: &mut J, can: &dyn Fn(&str) -> bool, public: bool) -> Result<()> {
    if let Some(h) = b.get_mut("html") {
        redact(h, can, public)?
    }
    if b["type"] == "table" {
        for r in b["cells"].list_mut()? {
            for cell in r.list_mut()? {
                redact(cell, can, public)?;
            }
        }
    }
    Ok(())
}
fn restore(s: &Scope, orig: &str, new: &str) -> Result<String> {
    let hidden = spans(orig, Some(&|p| s.role(p) > 0), s.u.public())?;
    let markers = spans(new, None, false)?;
    ensure(hidden.len() == markers.len(), 409, PROTECTED)?;
    let mut result = String::new();
    let mut n = 0;
    for (i, ((from, _), (to, id))) in hidden.iter().zip(markers.iter()).enumerate() {
        ensure(*id == i.to_string(), 409, PROTECTED)?;
        result += &new[n..to.start];
        result += &orig[from.clone()];
        n = to.end;
    }
    result += &new[n..];
    Ok(result)
}
pub fn retain(s: &Scope, orig: &J, view: &J, curr: &mut J) -> Result<()> {
    if view["html"].s().contains(MARK) || curr["html"].s().to_ascii_lowercase().contains(MARK) {
        let val = restore(s, orig["html"].s(), curr["html"].s())?;
        curr["html"] = J::String(val);
    }
    if view["type"] != "table" && curr["type"] != "table" {
        return Ok(());
    }
    for r in 0..view["cells"].items().len().max(curr["cells"].items().len()) {
        for c in 0..view["cells"][r]
            .items()
            .len()
            .max(curr["cells"][r].items().len())
        {
            let old = view["cells"][r][c].s().contains(MARK);
            if old || curr["cells"][r][c].s().to_ascii_lowercase().contains(MARK) {
                ensure(
                    curr["type"] == "table" && curr["cells"][r][c].is_string(),
                    409,
                    PROTECTED,
                )?;
                let restored = restore(
                    s,
                    if old { orig["cells"][r][c].s() } else { "" },
                    curr["cells"][r][c].s(),
                )?;
                curr["cells"][r][c] = J::String(restored);
            }
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn redact_only_hidden_markup() {
        let mut value=json!("🧭 中文<a href=\"#/a?x=3\">ok</a><A data-ref='b'>secret</a>🙂<span data-person=x><span>x</span></span>末尾");
        redact(&mut value, &|v| v == "a", true).unwrap();
        assert_eq!(
            value,
            r##"🧭 中文<a href="#/a?x=3">ok</a><span data-bl-private="0" contenteditable="false">无权限的页面</span>🙂<span data-bl-private="1" contenteditable="false">工作区成员</span>末尾"##
        );
    }
}
