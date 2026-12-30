//! Search projected, unloaded notes. The offset, excerpt and first block
//! follow web/model.ts pageSearchText and searchTarget (UTF-16 offsets).
//! Never store the query or depend on a previous request's access checks.
use crate::common::*;

fn js_space(c: char) -> bool {
    c == '\u{feff}' || c.is_whitespace() && c != '\u{85}'
}

fn extract(html: &str) -> std::borrow::Cow<'_, str> {
    use std::borrow::Cow;
    static TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new("<[^>]*>").unwrap());
    static ESCAPE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i-u)&(?:#x27|#39|nbsp|amp|lt|gt|quot);").unwrap());
    let text = if html.contains('<') {
        static BLOCK: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"(?i)^</?(br|div|p|li|tr|td|th|h[1-6])\b").unwrap()
        });
        TAG.replace_all(html, |caps: &regex::Captures| if BLOCK.is_match(&caps[0]) { " " } else { "" })
    } else {
        Cow::Borrowed(html)
    };
    if !text.contains('&') {
        return text;
    }
    let decoded = ESCAPE.replace_all(&text, |caps: &regex::Captures| {
        match caps[0].to_ascii_lowercase().as_str() {
            "&nbsp;" => " ",
            "&amp;" => "&",
            "&lt;" => "<",
            "&gt;" => ">",
            "&quot;" => "\"",
            _ => "'",
        }
    });
    Cow::Owned(decoded.into_owned())
}

fn append(text: &mut String, source: &str) {
    for word in source.split(js_space).filter(|word| !word.is_empty()) {
        if !text.is_empty() {
            text.push(' ');
        }
        text.push_str(word);
    }
}

pub fn hit(page: &J, term: &str) -> Option<J> {
    let mut display = String::new();
    let mut blocks = Vec::new();
    for block in page["blocks"].items() {
        let before = display.len();
        append(&mut display, &extract(block["html"].s()));
        for key in ["caption", "name", "url"] {
            append(&mut display, block[key].s());
        }
        for row in block["cells"].items() {
            for cell in row.items() {
                append(&mut display, &extract(cell.s()));
            }
        }
        if display.len() > before {
            blocks.push((before, &block["id"]));
        }
    }
    let lower = display.to_lowercase();
    let first = lower.find(term)?;
    let offset = lower[..first].encode_utf16().count();
    let length = lower.encode_utf16().count();
    let occurrences = lower.matches(term).take(12).count();
    // Folded UTF-16 offsets rank hits, but slicing the original by that
    // offset would skip the match after letters like İ. Map the start once,
    // then take whole Unicode scalars on both sides of the display window.
    let mut folded = 0;
    let source = display.char_indices().find_map(|(at, ch)| {
        folded += ch.to_lowercase().map(char::len_utf16).sum::<usize>();
        (folded > offset).then_some(at)
    })?;
    let (_, block) = blocks.into_iter().rfind(|(start, _)| *start <= source)?;
    let mut start = source;
    let mut preceding = 0;
    for (at, ch) in display[..source].char_indices().rev() {
        preceding += ch.len_utf16();
        if preceding > 20 {
            break;
        }
        start = at;
    }
    let mut end = source;
    let mut following = 0;
    for ch in display[source..].chars() {
        following += ch.len_utf16();
        if following > 80 {
            break;
        }
        end += ch.len_utf8();
    }
    let excerpt = &display[start..end];
    Some(
        json!({"at":offset,"length":length,"count":occurrences,"block":block,
        "detail":if start>0 { format!("…{excerpt}") } else { excerpt.to_owned() }}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn match_uses_rendered_text_not_markup_and_returns_utf16_positions() {
        let page = json!({"blocks":[{"id":"a","html":"<b>🌿</b> &nbsp;\n 甲"},
            {"id":"empty","html":"<br>"},{"id":"b","html":"<a href=\"exclusive\">乙</a> A&amp;B a&amp;b"}]});
        assert_eq!(hit(&page, "甲 乙").unwrap()["block"], "a");
        assert_eq!(hit(&page, "乙").unwrap()["at"], 5);
        let a = hit(&page, "a&b").unwrap();
        assert_eq!(a["detail"], "🌿 甲 乙 A&B a&b");
        assert_eq!(a["at"], 7);
        assert_eq!(a["block"], "b");
        assert_eq!(a["count"], 2);
        assert_eq!(a["length"], 14);
        assert!(hit(&page, "exclusive").is_none());
    }
    #[test]
    fn match_handles_expanding_case_folds_and_bounds_the_excerpt() {
        let page = json!({"blocks":[{"id":"a","html":"İ".repeat(40)},{"id":"b","html":"词语".repeat(2000)}]});
        let a = hit(&page, "词语").unwrap();
        assert_eq!(a["at"], 81);
        assert_eq!(a["block"], "b");
        assert_eq!(a["count"], 12);
        assert!(a["detail"].s().encode_utf16().count() <= 101);
        assert!(a["detail"]
            .s()
            .starts_with(&format!("…{} 词语", "İ".repeat(19))));
    }
    #[test]
    fn preview_never_splits_a_surrogate_pair() {
        let page = json!({"blocks":[{"id":"a","html":format!("🌱{}目标{}🌿", "光".repeat(19), "水".repeat(77))}]});
        let a = hit(&page, "目标").unwrap();
        assert_eq!(a["at"], 21);
        assert!(a["detail"].s().ends_with('水'));
        assert!(!a["detail"].s().contains('�'));
    }
}
