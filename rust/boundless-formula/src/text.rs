//! Rich output stays structured; textual formula operations use its plain label.
use crate::value::{FResult, FormulaError, TextRun, Value};
use regex::{Regex, RegexBuilder};
use std::{cell::RefCell, collections::VecDeque, sync::LazyLock};

fn styled(runs: Vec<TextRun>) -> FResult<Value> {
    if runs.len() > 1024 {
        return Err(FormulaError::runtime("结果过长"));
    }
    let name = runs.iter().map(|r| r.text.as_str()).collect::<String>();
    Ok(
        if !name.is_empty() && runs.iter().any(|r| !r.styles.is_empty()) {
            Value::Styled {
                name,
                runs: runs.into(),
            }
        } else {
            Value::Str(name)
        },
    )
}

fn runs(value: &Value) -> Vec<TextRun> {
    match value {
        Value::Styled { runs, .. } => runs.to_vec(),
        _ => vec![TextRun {
            text: value.scalar(),
            styles: vec![],
        }],
    }
}

pub fn combine(values: &[Value], separator: &str) -> FResult<Value> {
    if !values.iter().any(|v| matches!(v, Value::Styled { .. })) {
        return Ok(Value::Str(
            values
                .iter()
                .map(Value::scalar)
                .collect::<Vec<_>>()
                .join(separator),
        ));
    }
    let mut out = Vec::new();
    for (i, value) in values.iter().enumerate() {
        if i > 0 && !separator.is_empty() {
            out.push(TextRun {
                text: separator.to_owned(),
                styles: vec![],
            });
        }
        out.extend(runs(value));
        if out.len() > 1024 {
            return Err(FormulaError::runtime("结果过长"));
        }
    }
    styled(out)
}

pub fn style(value: &Value, args: &[Value], remove: bool) -> FResult<Value> {
    if remove && args.is_empty() {
        return Ok(Value::Str(value.scalar()));
    }
    let mut out = runs(value);
    for arg in args {
        let key = arg.scalar();
        let mark = matches!(key.as_str(), "b" | "u" | "i" | "s" | "c");
        let color = key.strip_suffix("_background").unwrap_or(&key);
        if !mark
            && !matches!(
                color,
                "gray"
                    | "brown"
                    | "orange"
                    | "yellow"
                    | "green"
                    | "blue"
                    | "purple"
                    | "pink"
                    | "red"
            )
        {
            return Err(FormulaError::runtime("无效的文字样式"));
        }
        for run in &mut out {
            if remove {
                run.styles.retain(|s| *s != key);
            } else if !run.styles.contains(&key) {
                if !mark {
                    run.styles.retain(|s| {
                        s.len() == 1 || s.ends_with("_background") != key.ends_with("_background")
                    });
                }
                run.styles.push(key.clone());
            }
        }
    }
    styled(out)
}

thread_local! {
    static PATTERNS: RefCell<VecDeque<(String, Regex)>> = const { RefCell::new(VecDeque::new()) };
}

// Match RE2's ASCII Perl classes without changing Unicode literals,
// character properties, or the behavior of "." over multi-byte characters.
fn re2_classes(source: &str) -> String {
    let mut out = String::new();
    let mut chars = source.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('d') => out.push_str("[0-9]"),
            Some('D') => out.push_str("[^0-9]"),
            Some('w') => out.push_str("[A-Za-z0-9_]"),
            Some('W') => out.push_str("[^A-Za-z0-9_]"),
            Some('s') => out.push_str(r"[\t\n\f\r ]"),
            Some('S') => out.push_str(r"[^\t\n\f\r ]"),
            Some('b') => out.push_str(r"(?-u:\b)"),
            Some('B') => out.push_str(r"(?-u:\B)"),
            Some(other) => {
                out.push('\\');
                out.push(other);
            }
            None => out.push('\\'),
        }
    }
    out
}

fn pattern(source: &str) -> FResult<Regex> {
    if source.encode_utf16().count() > 512 {
        return Err(FormulaError::runtime("正则表达式过长"));
    }
    PATTERNS.with(|cache| {
        let mut cache = cache.borrow_mut();
        if let Some((_, value)) = cache.iter().find(|(s, _)| s == source) {
            return Ok(value.clone());
        }
        let re = RegexBuilder::new(&re2_classes(source))
            .size_limit(2 << 20)
            .build()
            .map_err(|_| FormulaError::runtime("正则表达式无效"))?;
        if cache.len() >= 32 {
            cache.pop_front();
        }
        cache.push_back((source.to_owned(), re.clone()));
        Ok(re)
    })
}

pub fn regex_fn(op: &str, value: &str, source: &str, replacement: &str) -> FResult<Value> {
    let re = pattern(source)?;
    if op == "test" {
        return Ok(Value::Bool(re.is_match(value)));
    }
    if op == "match" {
        let mut hits = Vec::new();
        let mut size = 1;
        for hit in re.find_iter(value) {
            size += hit.as_str().encode_utf16().count() + 1;
            if size > 30000 {
                return Err(FormulaError::runtime("结果过长"));
            }
            hits.push(Value::Str(hit.as_str().to_owned()));
        }
        return Ok(Value::List(hits.into()));
    }
    static TOKEN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\$(\$|&|[0-9]{1,2})").unwrap());
    let mut result = String::new();
    let mut cursor = 0;
    for hit in re.captures_iter(value) {
        let matched = hit.get(0).unwrap();
        result.push_str(&value[cursor..matched.start()]);
        cursor = matched.end();
        let mut pos = 0;
        for token in TOKEN.find_iter(replacement) {
            result.push_str(&replacement[pos..token.start()]);
            let text = match token.as_str() {
                "$$" => "$",
                "$&" => matched.as_str(),
                token => {
                    let n: usize = token[1..].parse().unwrap();
                    if n < hit.len() {
                        hit.get(n).map_or("", |m| m.as_str())
                    } else {
                        token
                    }
                }
            };
            result.push_str(text);
            pos = token.end();
            if result.len() > 120_000 {
                return Err(FormulaError::runtime("结果过长"));
            }
        }
        result.push_str(&replacement[pos..]);
        if result.len() > 120_000 {
            return Err(FormulaError::runtime("结果过长"));
        }
        if op != "replaceAll" {
            break;
        }
    }
    result.push_str(&value[cursor..]);
    Ok(Value::Str(result))
}
