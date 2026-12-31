//! Data-only Markdown converter shared by the MCP read and write paths.
use crate::{
    common::*,
    refs,
    rich::{quoted, text_of},
};
use html5gum::Token;
pub fn id() -> String {
    hex::encode(rand::random::<[u8; 16]>())
}
pub fn escape(s: &str) -> String {
    quoted(s).replace("\r\n", "\n").replace('\n', "<br>")
}
// Protect code before parsing emphasis, including emphasis spanning a code
// token. Pair only runs of equal width, as in web/markdown-inline.ts.
fn inline(s: &str) -> String {
    if !s.contains('`') {
        return inline_marks(s);
    }
    static TICKS: LazyLock<Regex> = LazyLock::new(|| Regex::new("`+").unwrap());
    let runs: Vec<_> = TICKS.find_iter(s).collect();
    let mut next = HashMap::new();
    let mut close = vec![None; runs.len()];
    for (i, run) in runs.iter().enumerate().rev() {
        close[i] = next.insert(run.len(), i);
    }
    let mut values = Vec::new();
    let mut plain = String::new();
    let mut start = 0;
    let mut i = 0;
    while i < runs.len() {
        let Some(j) = close[i] else {
            i += 1;
            continue;
        };
        let mut value = &s[runs[i].end()..runs[j].start()];
        if value.starts_with(' ') && value.ends_with(' ') && !value.trim().is_empty() {
            value = &value[1..value.len() - 1];
        }
        plain.push_str(&s[start..runs[i].start()].replace('\0', "�"));
        plain.push('\0');
        values.push(value);
        start = runs[j].end();
        i = j + 1;
    }
    plain.push_str(&s[start..].replace('\0', "�"));
    let marked = inline_marks(&plain);
    let mut parts = marked.split('\0');
    let mut result = parts.next().unwrap_or_default().to_owned();
    for (code, tail) in values.into_iter().zip(parts) {
        result.push_str("<code>");
        result.push_str(&escape(code));
        result.push_str("</code>");
        result.push_str(tail);
    }
    result
}

fn inline_marks(s: &str) -> String {
    // Newlines here are <br> inside a table cell. Paragraphs are parsed
    // one physical line at a time.
    static MARKS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"\*\*([^*]+)\*\*|~~([^~]+)~~|\*([^*]+)\*|\[([^\]]+)\]\((https?://[^\s)<>\x00]+)\)",
        )
        .unwrap()
    });
    let mut result = String::new();
    let mut end = 0;
    for m in MARKS.captures_iter(s) {
        let span = m.get(0).unwrap();
        result += &escape(&s[end..span.start()]);
        if m.get(4).is_some() {
            result += &format!(
                r#"<a href="{}" target="_blank" rel="noopener noreferrer">{}</a>"#,
                escape(&m[5]),
                escape(&m[4])
            );
        } else {
            for (i, tag) in ["strong", "s", "em"].iter().enumerate() {
                if let Some(v) = m.get(i + 1) {
                    result += &format!("<{tag}>{}</{tag}>", escape(v.as_str()));
                    break;
                }
            }
        }
        end = span.end();
    }
    result += &escape(&s[end..]);
    result
}
pub fn block(kind: &str, html: &str) -> J {
    json!({"id":id(),"type":kind,"html":html})
}
// Match markdownCells in web/markdown-inline.ts, including empty edge cells.
fn table_row(line: &str) -> Vec<String> {
    static SPECIAL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\\(?:[\\|]|<br\s*/?>)|<br\s*/?>|\|").unwrap());
    let row = line.trim().strip_prefix('|').unwrap_or(line);
    let mut cells = Vec::new();
    let mut cell = String::new();
    let mut pos = 0;
    for m in SPECIAL.find_iter(row) {
        cell += &row[pos..m.start()];
        match m.as_str() {
            "|" => {
                cells.push(inline(cell.trim_matches([' ', '\t'])));
                cell.clear();
            }
            escaped if escaped.starts_with('\\') => cell += &escaped[1..],
            _ => cell.push('\n'),
        }
        pos = m.end();
    }
    if pos != row.len() || !cell.is_empty() || cells.is_empty() {
        cell += &row[pos..];
        cells.push(inline(cell.trim_matches([' ', '\t'])));
    }
    cells
}
fn table_markdown(html: &str) -> String {
    static ESCAPE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)[\\|]|<br\s*/?>").unwrap());
    ESCAPE
        .replace_all(&text_md(html), r"\$0")
        .replace('\n', "<br>")
}
fn expand_tabs_2(original: &str) -> String {
    let mut expanded = String::with_capacity(original.len());
    let mut n = 0;
    for c in original.chars() {
        if c == '\t' {
            let len = 2 - n % 2;
            expanded.push_str(&" ".repeat(len));
            n += len;
        } else {
            expanded.push(c);
            n += 1;
        }
    }
    expanded
}
fn fence_open(line: &str) -> Option<(u8, usize, &str)> {
    let ch = *line.as_bytes().first()?;
    if ch != b'`' && ch != b'~' {
        return None;
    }
    let count = line.bytes().take_while(|&b| b == ch).count();
    if count < 3 {
        return None;
    }
    let info = &line[count..];
    if ch == b'`' && info.contains('`') {
        return None;
    }
    Some((ch, count, info.trim()))
}
fn is_fence_close(raw: &str, ch: u8, count: usize) -> bool {
    let trimmed = raw.trim();
    trimmed.len() >= count && trimmed.bytes().all(|b| b == ch)
}
fn trim_paragraph_break(line: &str) -> &str {
    if line.ends_with("  ") {
        return line.trim_end_matches(' ');
    }
    if let Some(stripped) = line.strip_suffix('\\') {
        let slashes = line.bytes().rev().take_while(|&b| b == b'\\').count();
        if slashes % 2 == 1 {
            return stripped;
        }
    }
    line
}
fn push_block(result: &mut Vec<J>, b: J) -> Result<()> {
    ensure(result.len() < 100000, 413, "内容块过多")?;
    result.push(b);
    Ok(())
}
fn flush_paragraph(
    result: &mut Vec<J>,
    para_lines: &mut Vec<String>,
    para_depth: &mut usize,
) -> Result<()> {
    if para_lines.is_empty() {
        return Ok(());
    }
    let last = para_lines.len() - 1;
    let html = para_lines
        .iter()
        .enumerate()
        .map(|(idx, text)| {
            let part = if idx < last {
                trim_paragraph_break(text)
            } else {
                text.as_str()
            };
            inline(part)
        })
        .collect::<Vec<_>>()
        .join("<br>");
    let mut b = block("text", &html);
    b["depth"] = (*para_depth).into();
    para_lines.clear();
    *para_depth = 0;
    push_block(result, b)
}
pub fn blocks(source: &str) -> Result<Vec<J>> {
    static LINE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:(?:[-*+] )?\[([ xX])\]\s*|(#{1,6})\s+|(\d+[.)])\s+|([-*+] )|(>)\s*|(-{3,}|\*{3,}|_{3,})\s*$)").unwrap()
    });
    static HEAD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*\|[ :|\-]+\|\s*$").unwrap());
    static IMAGE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r#"^!\[[^\]\n]*\]\((?:[^\s()\n]|\([^\s()\n]*\))+(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\)\s*$"#,
        )
        .unwrap()
    });
    let normalized = source.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines = normalized.lines().peekable();
    let mut result = vec![];
    let mut para_lines: Vec<String> = vec![];
    let mut para_depth = 0usize;
    while let Some(original) = lines.next() {
        let expanded = expand_tabs_2(original);
        let line = expanded.trim_start();
        let depth = (expanded[..expanded.len() - line.len()].chars().count() / 2).min(8);
        if line.is_empty() {
            flush_paragraph(&mut result, &mut para_lines, &mut para_depth)?;
            continue;
        }
        if let Some((ch, count, lang)) = fence_open(line) {
            flush_paragraph(&mut result, &mut para_lines, &mut para_depth)?;
            let body = lines
                .by_ref()
                .take_while(|s| !is_fence_close(s, ch, count))
                .collect::<Vec<_>>()
                .join("\n");
            let mut b = block("code", &escape(&body));
            b.merge(json!({
                "depth": depth,
                "language": if lang.is_empty() { "Plain text" } else { lang }
            }));
            push_block(&mut result, b)?;
        } else if line.starts_with('|')
            && lines
                .peek()
                .is_some_and(|v| HEAD.is_match(v) && v.contains('-'))
        {
            flush_paragraph(&mut result, &mut para_lines, &mut para_depth)?;
            lines.next();
            let mut rows = vec![line];
            while let Some(v) = lines.next_if(|s| s.trim_start().starts_with('|')) {
                rows.push(v);
            }
            let mut cells = rows.iter().map(|s| table_row(s)).collect::<Vec<_>>();
            let width = cells.iter().map(Vec::len).max().unwrap_or(1);
            ensure(
                cells.len().saturating_mul(width) <= 1_000_000,
                413,
                "表格过大",
            )?;
            for row in &mut cells {
                row.resize(width, String::new());
            }
            let mut b = block("table", "");
            b.merge(json!({"cells":cells,"widths":vec![160;width],"header":true,"first":false}));
            push_block(&mut result, b)?;
        } else if let Some(m) = LINE.captures(line).filter(|marks| {
            // A link whose label is "x" is not a task checkbox.
            marks
                .get(1)
                .is_none_or(|label| !line[label.end()..].starts_with("]("))
        }) {
            flush_paragraph(&mut result, &mut para_lines, &mut para_depth)?;
            let content = &line[m.get(0).unwrap().end()..];
            let mut checked = None;
            let kind = if let Some(x) = m.get(1) {
                checked = Some(x.as_str() != " ");
                "todo"
            } else if let Some(t) = m.get(2) {
                match t.len() {
                    1 => "h1",
                    2 => "h2",
                    _ => "h3",
                }
            } else if m.get(3).is_some() {
                "number"
            } else if m.get(4).is_some() {
                "bullet"
            } else if m.get(5).is_some() {
                "quote"
            } else {
                "divider"
            };
            let mut b = block(kind, &inline(content));
            b["depth"] = depth.into();
            if let Some(done) = checked {
                b["checked"] = done.into();
            }
            push_block(&mut result, b)?;
        } else if IMAGE.is_match(line) {
            flush_paragraph(&mut result, &mut para_lines, &mut para_depth)?;
            let mut b = block("text", &inline(line.trim_end()));
            b["depth"] = depth.into();
            push_block(&mut result, b)?;
        } else {
            if !para_lines.is_empty() && para_depth != depth {
                flush_paragraph(&mut result, &mut para_lines, &mut para_depth)?;
            }
            if para_lines.is_empty() {
                para_depth = depth;
            }
            para_lines.push(line.to_owned());
        }
    }
    flush_paragraph(&mut result, &mut para_lines, &mut para_depth)?;
    Ok(result)
}
pub fn new_page(title: &str, icon: &str, md: &str) -> Result<J> {
    let stamp = now();
    let mut content = blocks(md)?;
    if content.is_empty() {
        content.push(block("text", ""));
    }
    Ok(
        json!({"id":id(),"parent":null,"title":title,"icon":icon,"created":stamp,"updated":stamp,"blocks":content,"props":{}}),
    )
}
fn marker(tag: &[u8]) -> &'static str {
    match tag {
        b"b" | b"strong" => "**",
        b"i" | b"em" => "*",
        b"s" | b"del" | b"strike" => "~~",
        _ => "",
    }
}
fn code_span(text: &str) -> String {
    let max_run = text
        .as_bytes()
        .split(|&b| b != b'`')
        .map(<[u8]>::len)
        .max()
        .unwrap_or(0);
    let fence = "`".repeat(max_run + 1);
    let pad = if text.starts_with('`')
        || text.ends_with('`')
        || text.starts_with(' ') && text.ends_with(' ') && !text.trim().is_empty()
    {
        " "
    } else {
        ""
    };
    format!("{fence}{pad}{text}{pad}{fence}")
}

fn text_md(s: &str) -> String {
    if !s.contains(['&', '<']) {
        return s.to_owned();
    }
    let mut out = String::new();
    let mut urls = vec![];
    let mut code_start = None;
    for t in refs::tokens(s) {
        match t {
            Token::StartTag(t) => match t.name.as_slice() {
                b"br" => out.push('\n'),
                b"code" if !t.self_closing => code_start = Some(out.len()),
                b"a" => {
                    urls.push(refs::attr(&t, "href").to_owned());
                    out.push('[');
                }
                name => out += marker(name),
            },
            Token::EndTag(t) if t.name.as_slice() == b"code" => {
                if let Some(start) = code_start.take() {
                    let text = out.split_off(start);
                    out += &code_span(&text);
                }
            }
            Token::EndTag(t) if t.name.as_slice() == b"a" => {
                if let Some(url) = urls.pop() {
                    out += &format!("]({url})");
                }
            }
            Token::EndTag(t) => out += marker(&t.name),
            Token::String(t) => out += &String::from_utf8_lossy(&t.value),
            _ => (),
        }
    }
    out
}
pub fn block_meta(doc: &J, b: &J) -> J {
    let mut out = json!({"id":b["id"],"type":b["type"],"text":text_of(b["html"].s())});
    for k in [
        "checked",
        "depth",
        "columns",
        "side",
        "language",
        "caption",
        "media",
        "alt",
        "emoji",
        "url",
        "name",
        "page",
        "db",
        "linked",
        "closed",
        "columnWidths",
        "columnPath",
        "columnRatio",
        "columnCount",
        "color",
        "bg",
        "width",
        "align",
        "href",
        "hideTitle",
        "kind",
        "tone",
        "height",
    ] {
        if let Some(v) = b.get(k) {
            out[k] = v.clone();
        }
    }
    match b["type"].s(){
 "table"=>out.merge(json!({"cells":b["cells"].items().iter().map(|r|r.items().iter().map(|v|text_of(v.s())).collect::<Vec<_>>()).collect::<Vec<_>>(),"merges":b.get("merges").cloned().unwrap_or_else(||json!([])),"header":b["header"].yes(),"first_column":b["first"].yes()})),
 "database" if doc["dbs"].get(b["db"].s()).is_some()=>out.merge(json!({"database_id":b["db"],"title":doc["dbs"][b["db"].s()]["title"],"views":b["views"].items().iter().map(crate::tool_design::summary).collect::<Vec<_>>()})),
 "page"|"link"=>out["text"]=doc["pages"][b["page"].s()]["title"].s().into(),
 _=>()
 }
    out
}
pub fn block_md(doc: &J, b: &J) -> String {
    let txt = b["html"].s();
    let prefix = match b["type"].s() {
        "h1" => "# ",
        "h2" => "## ",
        "h3" => "### ",
        "quote" => "> ",
        "bullet" | "toggle" => "- ",
        "number" => "1. ",
        "divider" => "---",
        "todo" if b["checked"].yes() => "- [x] ",
        "todo" => "- [ ] ",
        "callout" => &format!("> {} ", opt(b, "emoji", "💡")),
        "code" => {
            let body = text_of(txt);
            let lang = b["language"].s();
            let mark = if lang.contains('`') { '~' } else { '`' };
            let count = body
                .lines()
                .map(str::trim)
                .filter(|line| line.trim_matches(mark).is_empty())
                .map(str::len)
                .max()
                .unwrap_or(0);
            let fence = mark.to_string().repeat(3.max(count + 1));
            return format!("{fence}{lang}\n{body}\n{fence}");
        }
        "table" => {
            let mut rows = b["cells"]
                .items()
                .iter()
                .map(|r| {
                    format!(
                        "| {} |",
                        r.items()
                            .iter()
                            .map(|x| table_markdown(x.s()))
                            .collect::<Vec<_>>()
                            .join(" | ")
                    )
                })
                .collect::<Vec<_>>();
            if !rows.is_empty() {
                rows.insert(
                    1,
                    format!(
                        "| {} |",
                        vec!["---"; b["cells"][0].items().len()].join(" | ")
                    ),
                );
            }
            return rows.join("\n");
        }
        "page" | "link" => {
            return format!(
                "[{}](#/{})",
                doc["pages"][b["page"].s()]["title"].s(),
                b["page"].s()
            )
        }
        "database" => {
            return format!(
                "[Database: {}](boundless:database/{})",
                doc["dbs"][b["db"].s()]["title"].s(),
                b["db"].s()
            )
        }
        "widget" => return format!("[Widget: {}] {}", b["kind"].s(), b["caption"].s()),
        "bookmark" => return format!("[{}]({})", b["name"].s(), b["url"].s()),
        _ if b["media"].yes() => {
            let m = &b["media"];
            let url = if m["url"].yes() {
                m["url"].s().to_owned()
            } else {
                format!("/api/assets/{}", m["asset"].s())
            };
            return format!(
                "{}[{}]({url})",
                if b["type"] == "image" { "!" } else { "" },
                if b["caption"].yes() {
                    b["caption"].s()
                } else {
                    m["name"].s()
                }
            );
        }
        _ => "",
    };
    format!(
        "{}{}{}",
        "  ".repeat(b["depth"].n().clamp(0, 8) as usize),
        prefix,
        text_md(txt)
    )
}

#[cfg(test)]
#[path = "markdown_tests.rs"]
mod tests;
