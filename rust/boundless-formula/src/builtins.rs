#![forbid(unsafe_code)]

use crate::date::{
    date_between, date_shift_str, format_date, is_date_only_str, iso_week_number, parse_date_value,
    weekday_sun0, LocalDateTime,
};
use crate::value::{js_round, FResult, FormulaError, Value};
use icu_collator::{preferences::CollationNumericOrdering, Collator, CollatorBorrowed, CollatorPreferences};
use std::collections::HashMap;
use std::sync::{Arc, LazyLock};
use std::time::{SystemTime, UNIX_EPOCH};

pub const MIN_TZ_OFFSET_MIN: i32 = -720; // UTC-12:00
pub const MAX_TZ_OFFSET_MIN: i32 = 840; // UTC+14:00

pub fn system_now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy)]
pub struct RuntimeContext {
    pub now_ms: i64,
    pub tz_offset_min: i32,
}

impl RuntimeContext {
    /// Live wall-clock context with an explicit UTC offset in minutes (e.g. `480` for UTC+08:00, `0` for UTC).
    pub fn now_with_tz(tz_offset_min: i32) -> Self {
        Self {
            now_ms: system_now_ms(),
            tz_offset_min: tz_offset_min.clamp(MIN_TZ_OFFSET_MIN, MAX_TZ_OFFSET_MIN),
        }
    }

    /// Deterministic injected clock for reproducible unit/differential tests ONLY.
    pub const fn fixed_for_test(now_ms: i64, tz_offset_min: i32) -> Self {
        Self {
            now_ms,
            tz_offset_min,
        }
    }

    /// Fixed UTC+08:00 reference clock (`2025-12-25T00:00:00Z`) for deterministic tests ONLY.
    pub const fn fixed_test_default() -> Self {
        Self::fixed_for_test(1_766_620_800_000, 480)
    }
}

impl Default for RuntimeContext {
    /// Defaults to the live system wall clock in UTC (`tz_offset_min = 0`).
    fn default() -> Self {
        Self::now_with_tz(0)
    }
}

pub fn is_known_builtin(name: &str) -> bool {
    matches!(
        name,
        "if" | "ifs"
            | "and"
            | "or"
            | "not"
            | "empty"
            | "format"
            | "toNumber"
            | "length"
            | "lower"
            | "upper"
            | "trim"
            | "substring"
            | "slice"
            | "replace"
            | "replaceAll"
            | "contains"
            | "includes"
            | "equal"
            | "unequal"
            | "repeat"
            | "concat"
            | "split"
            | "join"
            | "at"
            | "sort"
            | "reverse"
            | "flat"
            | "first"
            | "last"
            | "unique"
            | "sign"
            | "cbrt"
            | "pi"
            | "exp"
            | "log10"
            | "log2"
            | "ln"
            | "median"
            | "abs"
            | "round"
            | "floor"
            | "ceil"
            | "sqrt"
            | "pow"
            | "mod"
            | "min"
            | "max"
            | "sum"
            | "mean"
            | "add"
            | "subtract"
            | "multiply"
            | "divide"
            | "now"
            | "today"
            | "dateRange"
            | "dateStart"
            | "dateEnd"
            | "fromTimestamp"
            | "week"
            | "hour"
            | "minute"
            | "year"
            | "month"
            | "date"
            | "day"
            | "timestamp"
            | "parseDate"
            | "dateAdd"
            | "dateSubtract"
            | "dateBetween"
            | "formatDate"
            | "formatNumber"
    )
}

fn arg_or_null(args: &[Value], i: usize) -> &Value {
    static NULL: Value = Value::Null;
    args.get(i).unwrap_or(&NULL)
}

fn flatten_one(args: &[Value]) -> Vec<&Value> {
    let mut out = Vec::with_capacity(args.len());
    for a in args {
        if let Value::List(items) = a {
            for item in items.iter() {
                out.push(item);
            }
        } else {
            out.push(a);
        }
    }
    out
}

// Intl.NumberFormat uses halfExpand on the shortest decimal representation.
// Shift the decimal point before rounding percentages to avoid binary ties.
fn fixed_decimal(x: f64, digits: usize, percent: bool) -> String {
    let raw = x.abs().to_string();
    let (int, frac) = raw.split_once('.').unwrap_or((&raw, ""));
    let keep = int.len() + digits + if percent { 2 } else { 0 };
    let mut buf = [int, frac].concat().into_bytes();
    let mut carry = buf.get(keep).is_some_and(|d| *d >= b'5');
    buf.resize(keep, b'0');
    for d in buf.iter_mut().rev() {
        if !carry { break; }
        carry = *d == b'9';
        *d = if carry { b'0' } else { *d + 1 };
    }
    if carry { buf.insert(0, b'1'); }
    let skip = buf.iter().take(buf.len() - digits - 1).take_while(|&&d| d == b'0').count();
    if digits > 0 { buf.insert(buf.len() - digits, b'.'); }
    buf.drain(..skip);
    String::from_utf8(buf).expect("decimal digits")
}

fn format_number_en(x: f64, fmt: &str, digits: usize) -> String {
    let up = fmt.to_ascii_uppercase();
    let is_pct = up == "PERCENT";
    let is_curr = up.len() == 3 && up.bytes().all(|b| b.is_ascii_uppercase());
    let negative = x.is_sign_negative();
    let fixed = fixed_decimal(x, digits, is_pct);
    let (int_part, frac_part) = match fixed.split_once('.') {
        Some((i, f)) => (i, Some(f)),
        None => (fixed.as_str(), None),
    };
    let mut with_commas = String::with_capacity(int_part.len() + int_part.len() / 3 + 8);
    let ib = int_part.as_bytes();
    for (idx, &ch) in ib.iter().enumerate() {
        if idx > 0 && (ib.len() - idx) % 3 == 0 {
            with_commas.push(',');
        }
        with_commas.push(ch as char);
    }
    if let Some(f) = frac_part {
        with_commas.push('.');
        with_commas.push_str(f);
    }
    let sign = if negative { "-" } else { "" };
    if is_curr {
        let sym = match up.as_str() {
            "USD" => "$",
            "EUR" => "€",
            "GBP" => "£",
            "JPY" => "¥",
            "CNY" => "CN¥",
            "CAD" => "CA$",
            "AUD" => "A$",
            "NZD" => "NZ$",
            "HKD" => "HK$",
            "TWD" => "NT$",
            "INR" => "₹",
            "KRW" => "₩",
            "BRL" => "R$",
            "ILS" => "₪",
            "MXN" => "MX$",
            "PHP" => "₱",
            "XCG" => "Cg.\u{a0}",
            "VND" => "₫",
            "XAF" => "FCFA",
            "XCD" => "EC$",
            "XOF" => "F\u{202f}CFA",
            "XPF" => "CFPF",
            "XXX" => "¤",
            other => other,
        };
        let space = if sym.ends_with(char::is_alphabetic) { "\u{a0}" } else { "" };
        format!("{sign}{sym}{space}{with_commas}")
    } else if is_pct {
        format!("{sign}{with_commas}%")
    } else {
        format!("{sign}{with_commas}")
    }
}

pub fn call_builtin(name: &str, args: &[Value], ctx: RuntimeContext) -> FResult<Value> {
    match name {
        "if" => {
            if arg_or_null(args, 0).truthy() {
                Ok(arg_or_null(args, 1).clone())
            } else {
                Ok(arg_or_null(args, 2).clone())
            }
        }
        "ifs" => {
            let mut i = 0;
            while i < args.len() {
                if i == args.len() - 1 {
                    return Ok(args[i].clone());
                }
                if args[i].truthy() {
                    return Ok(args[i + 1].clone());
                }
                i += 2;
            }
            Ok(Value::Str(String::new()))
        }
        "and" => Ok(Value::Bool(args.iter().all(Value::truthy))),
        "or" => Ok(Value::Bool(args.iter().any(Value::truthy))),
        "not" => Ok(Value::Bool(!arg_or_null(args, 0).truthy())),
        "empty" => Ok(Value::Bool(arg_or_null(args, 0).is_empty())),
        "format" => Ok(Value::Str(arg_or_null(args, 0).scalar())),
        "toNumber" => Ok(Value::Number(arg_or_null(args, 0).to_num()?)),
        "length" => match arg_or_null(args, 0) {
            Value::List(items) => Ok(Value::Number(items.len() as f64)),
            other => Ok(Value::Number(other.scalar().chars().count() as f64)),
        },
        "lower" => Ok(Value::Str(arg_or_null(args, 0).scalar().to_lowercase())),
        "upper" => Ok(Value::Str(arg_or_null(args, 0).scalar().to_uppercase())),
        "trim" => Ok(Value::Str(
            arg_or_null(args, 0)
                .scalar()
                .trim_matches(crate::value::is_js_whitespace)
                .to_string(),
        )),
        "substring" => {
            let s = arg_or_null(args, 0).scalar();
            let u16s: Vec<u16> = s.encode_utf16().collect();
            let len = u16s.len();
            let a = arg_or_null(args, 1).to_num().unwrap_or(0.0).max(0.0) as usize;
            let b = if args.len() > 2 {
                arg_or_null(args, 2).to_num().unwrap_or(0.0).max(0.0) as usize
            } else {
                len
            };
            let lo = a.min(b).min(len);
            let hi = a.max(b).min(len);
            Ok(Value::Str(String::from_utf16_lossy(&u16s[lo..hi])))
        }
        "slice" => match arg_or_null(args, 0) {
            Value::List(items) => {
                let len = items.len() as isize;
                let norm = |raw: f64| -> usize {
                    let i = raw.trunc() as isize;
                    if i < 0 {
                        (len + i).max(0) as usize
                    } else {
                        i.min(len) as usize
                    }
                };
                let start = norm(arg_or_null(args, 1).to_num().unwrap_or(0.0));
                let end = if args.len() > 2 {
                    norm(arg_or_null(args, 2).to_num().unwrap_or(len as f64))
                } else {
                    items.len()
                };
                if start >= end {
                    Ok(Value::List(Arc::from([])))
                } else {
                    Ok(Value::List(Arc::from(&items[start..end])))
                }
            }
            other => {
                let s = other.scalar();
                let u16s: Vec<u16> = s.encode_utf16().collect();
                let len = u16s.len() as isize;
                let norm = |raw: f64| -> usize {
                    let i = raw.trunc() as isize;
                    if i < 0 {
                        (len + i).max(0) as usize
                    } else {
                        i.min(len) as usize
                    }
                };
                let start = norm(arg_or_null(args, 1).to_num().unwrap_or(0.0));
                let end = if args.len() > 2 {
                    norm(arg_or_null(args, 2).to_num().unwrap_or(len as f64))
                } else {
                    u16s.len()
                };
                if start >= end {
                    Ok(Value::Str(String::new()))
                } else {
                    Ok(Value::Str(String::from_utf16_lossy(&u16s[start..end])))
                }
            }
        },
        "replace" => {
            let s = arg_or_null(args, 0).scalar();
            let from = arg_or_null(args, 1).scalar();
            let to = arg_or_null(args, 2).scalar();
            Ok(Value::Str(s.replacen(&from, &to, 1)))
        }
        "replaceAll" => {
            let s = arg_or_null(args, 0).scalar();
            let from = arg_or_null(args, 1).scalar();
            let to = arg_or_null(args, 2).scalar();
            if s.encode_utf16().count().saturating_mul(to.encode_utf16().count()) > 1_000_000 {
                return Err(FormulaError::runtime("结果过长"));
            }
            Ok(Value::Str(s.replace(&from, &to)))
        }
        "contains" => {
            let s = arg_or_null(args, 0).scalar();
            let sub = arg_or_null(args, 1).scalar();
            Ok(Value::Bool(s.contains(&sub)))
        }
        "includes" => match arg_or_null(args, 0) {
            Value::List(items) => {
                let target = arg_or_null(args, 1);
                Ok(Value::Bool(items.iter().any(|x| x.equal_values(target))))
            }
            other => Ok(Value::Bool(other.scalar().contains(&arg_or_null(args, 1).scalar()))),
        },
        "equal" => Ok(Value::Bool(arg_or_null(args, 0).equal_values(arg_or_null(args, 1)))),
        "unequal" => Ok(Value::Bool(!arg_or_null(args, 0).equal_values(arg_or_null(args, 1)))),
        "repeat" => {
            let s = arg_or_null(args, 0).scalar();
            let count = arg_or_null(args, 1).to_num()?.trunc() as i64;
            let u16_len = s.encode_utf16().count() as i64;
            if !(0..=30000).contains(&count) || count.saturating_mul(u16_len) > 30000 {
                return Err(FormulaError::runtime("结果过长"));
            }
            Ok(Value::Str(s.repeat(count as usize)))
        }
        "concat" => {
            if args.iter().any(|a| matches!(a, Value::List(_))) {
                let mut out = Vec::new();
                for a in args {
                    match a {
                        Value::List(items) => out.extend(items.iter().cloned()),
                        other => out.push(other.clone()),
                    }
                }
                Ok(Value::List(out.into()))
            } else {
                let mut out = String::new();
                for a in args {
                    out.push_str(&a.scalar());
                }
                Ok(Value::Str(out))
            }
        }
        "split" => {
            let s = arg_or_null(args, 0).scalar();
            let sep = arg_or_null(args, 1).scalar();
            let parts: Vec<Value> = if sep.is_empty() {
                s.chars().map(|c| Value::Str(c.to_string())).collect()
            } else {
                s.split(&sep).map(|p| Value::Str(p.to_string())).collect()
            };
            Ok(Value::List(parts.into()))
        }
        "join" => {
            let list = arg_or_null(args, 0).as_list();
            let sep = if args.len() > 1 {
                arg_or_null(args, 1).scalar()
            } else {
                ",".into()
            };
            let sep_len = sep.encode_utf16().count();
            if list.len().saturating_sub(1).saturating_mul(sep_len) > 30000 {
                return Err(FormulaError::runtime("结果过长"));
            }
            Ok(Value::Str(
                list.iter().map(Value::scalar).collect::<Vec<_>>().join(&sep),
            ))
        }
        "at" => {
            let list = arg_or_null(args, 0).as_list();
            let idx = arg_or_null(args, 1).to_num()?.trunc() as isize;
            let resolved = if idx < 0 {
                list.len() as isize + idx
            } else {
                idx
            };
            if resolved < 0 || (resolved as usize) >= list.len() {
                Ok(Value::Null)
            } else {
                Ok(list[resolved as usize].clone())
            }
        }
        "sort" => {
            let mut list = arg_or_null(args, 0).as_list();
            static COLLATOR: LazyLock<CollatorBorrowed<'static>> = LazyLock::new(|| {
                let mut prefs = CollatorPreferences::from(icu_locale_core::locale!("zh-CN"));
                prefs.numeric_ordering = Some(CollationNumericOrdering::True);
                Collator::try_new(prefs, Default::default()).expect("compiled zh-CN data")
            });
            list.sort_by(|x, y| match (x, y) {
                (Value::Number(a), Value::Number(b)) => a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal),
                _ => COLLATOR.compare(&x.scalar(), &y.scalar()),
            });
            Ok(Value::List(list.into()))
        }
        "reverse" => {
            let mut list = arg_or_null(args, 0).as_list();
            list.reverse();
            Ok(Value::List(list.into()))
        }
        "flat" => {
            let list = arg_or_null(args, 0).as_list();
            let mut out = Vec::new();
            for item in list {
                match item {
                    Value::List(inner) => out.extend(inner.iter().cloned()),
                    other => out.push(other),
                }
            }
            Ok(Value::List(out.into()))
        }
        "first" => Ok(arg_or_null(args, 0).as_list().into_iter().next().unwrap_or(Value::Null)),
        "last" => Ok(arg_or_null(args, 0).as_list().into_iter().last().unwrap_or(Value::Null)),
        "unique" => {
            let list = arg_or_null(args, 0).as_list();
            // JS Map keeps the first position but the last value for a key.
            #[derive(PartialEq, Eq, Hash)]
            enum Key<'a> {
                Null,
                Bool(bool),
                Num(u64),
                Text(&'a str),
                List(*const [Value]),
                Range(*const str),
            }
            let mut positions = HashMap::new();
            let mut out = Vec::new();
            for item in &list {
                let key = match item {
                    Value::PageRef { id, .. } | Value::Str(id) => Key::Text(id),
                    Value::Number(n) => Key::Num(if *n == 0.0 { 0 } else { n.to_bits() }),
                    Value::Bool(b) => Key::Bool(*b),
                    Value::Null => Key::Null,
                    Value::List(items) => Key::List(Arc::as_ptr(items)),
                    Value::DateRange { start, .. } => Key::Range(Arc::as_ptr(start)),
                };
                let index = *positions.entry(key).or_insert(out.len());
                if index == out.len() {
                    out.push(item.clone());
                } else {
                    out[index] = item.clone();
                }
            }
            Ok(Value::List(out.into()))
        }
        "sign" => {
            let x = arg_or_null(args, 0).to_num()?;
            let r = if x == 0.0 { 0.0 } else if x > 0.0 { 1.0 } else { -1.0 };
            Ok(Value::Number(r))
        }
        "cbrt" => Ok(Value::Number(arg_or_null(args, 0).to_num()?.cbrt())),
        "pi" => Ok(Value::Number(std::f64::consts::PI)),
        "exp" => Ok(Value::Number(arg_or_null(args, 0).to_num()?.exp())),
        "log10" => Ok(Value::Number(arg_or_null(args, 0).to_num()?.log10())),
        "log2" => Ok(Value::Number(arg_or_null(args, 0).to_num()?.log2())),
        "ln" => Ok(Value::Number(arg_or_null(args, 0).to_num()?.ln())),
        "abs" => Ok(Value::Number(arg_or_null(args, 0).to_num()?.abs())),
        "round" => {
            let x = arg_or_null(args, 0).to_num()?;
            let n = if args.len() > 1 {
                arg_or_null(args, 1).to_num()?
            } else {
                0.0
            };
            let p = 10.0_f64.powf(n.clamp(-12.0, 12.0));
            Ok(Value::Number(js_round(x * p) / p))
        }
        "floor" => Ok(Value::Number(arg_or_null(args, 0).to_num()?.floor())),
        "ceil" => Ok(Value::Number(arg_or_null(args, 0).to_num()?.ceil())),
        "sqrt" => Ok(Value::Number(arg_or_null(args, 0).to_num()?.sqrt())),
        "pow" => Ok(Value::Number(
            arg_or_null(args, 0).to_num()?.powf(arg_or_null(args, 1).to_num()?),
        )),
        "mod" => Ok(Value::Number(
            arg_or_null(args, 0).to_num()? % arg_or_null(args, 1).to_num()?,
        )),
        "min" => {
            let flat = flatten_one(args);
            let mut m = f64::INFINITY;
            for v in flat {
                let n = v.to_num()?;
                if n < m {
                    m = n;
                }
            }
            Ok(Value::Number(m))
        }
        "max" => {
            let flat = flatten_one(args);
            let mut m = f64::NEG_INFINITY;
            for v in flat {
                let n = v.to_num()?;
                if n > m {
                    m = n;
                }
            }
            Ok(Value::Number(m))
        }
        "sum" => {
            let flat = flatten_one(args);
            let mut total = 0.0;
            for v in flat {
                total += v.to_num()?;
            }
            Ok(Value::Number(total))
        }
        "mean" => {
            let flat = flatten_one(args);
            let mut total = 0.0;
            for v in &flat {
                total += v.to_num()?;
            }
            Ok(Value::Number(total / (flat.len() as f64)))
        }
        "median" => {
            let flat = flatten_one(args);
            if flat.is_empty() {
                return Ok(Value::Str(String::new()));
            }
            let mut nums = Vec::with_capacity(flat.len());
            for v in flat {
                nums.push(v.to_num()?);
            }
            nums.sort_by(|a, b| a.total_cmp(b));
            let mid = nums.len() / 2;
            let res = if nums.len() % 2 == 1 {
                nums[mid]
            } else {
                (nums[mid - 1] + nums[mid]) / 2.0
            };
            Ok(Value::Number(res))
        }
        "add" => Ok(Value::Number(
            arg_or_null(args, 0).to_num()? + arg_or_null(args, 1).to_num()?,
        )),
        "subtract" => Ok(Value::Number(
            arg_or_null(args, 0).to_num()? - arg_or_null(args, 1).to_num()?,
        )),
        "multiply" => Ok(Value::Number(
            arg_or_null(args, 0).to_num()? * arg_or_null(args, 1).to_num()?,
        )),
        "divide" => Ok(Value::Number(
            arg_or_null(args, 0).to_num()? / arg_or_null(args, 1).to_num()?,
        )),
        "now" => {
            let dt = LocalDateTime::from_epoch_ms(ctx.now_ms, ctx.tz_offset_min, false);
            Ok(Value::Str(dt.to_iso_utc(ctx.tz_offset_min)))
        }
        "today" => {
            let dt = LocalDateTime::from_epoch_ms(ctx.now_ms, ctx.tz_offset_min, true);
            Ok(Value::Str(dt.format_calendar()))
        }
        "dateRange" => {
            let start = match arg_or_null(args, 0) {
                Value::DateRange { start, .. } => start.to_string(),
                other => other.scalar(),
            };
            let end = match arg_or_null(args, 1) {
                Value::DateRange { start: s, end: e } => Some(e.clone().unwrap_or_else(|| s.to_string())),
                Value::Null => None,
                other => {
                    let s = other.scalar();
                    if s.is_empty() { None } else { Some(s) }
                }
            };
            Ok(Value::DateRange { start: start.into(), end })
        }
        "dateStart" => match arg_or_null(args, 0) {
            Value::DateRange { start, .. } => Ok(Value::Str(start.to_string())),
            other => Ok(other.clone()),
        },
        "dateEnd" => match arg_or_null(args, 0) {
            Value::DateRange { start, end } => Ok(Value::Str(
                end.clone().filter(|s| !s.is_empty()).unwrap_or_else(|| start.to_string()),
            )),
            other => Ok(other.clone()),
        },
        "fromTimestamp" => {
            let n = arg_or_null(args, 0).to_num()?;
            let floored = (n / 60_000.0).floor() * 60_000.0;
            let dt = parse_date_value(&Value::Number(floored), ctx.tz_offset_min)?;
            Ok(Value::Str(dt.to_iso_utc(ctx.tz_offset_min)))
        }
        "week" => {
            let dt = parse_date_value(arg_or_null(args, 0), ctx.tz_offset_min)?;
            Ok(Value::Number(iso_week_number(dt.year, dt.month, dt.day) as f64))
        }
        "hour" => Ok(Value::Number(
            parse_date_value(arg_or_null(args, 0), ctx.tz_offset_min)?.hour as f64,
        )),
        "minute" => Ok(Value::Number(
            parse_date_value(arg_or_null(args, 0), ctx.tz_offset_min)?.minute as f64,
        )),
        "year" => Ok(Value::Number(
            parse_date_value(arg_or_null(args, 0), ctx.tz_offset_min)?.year as f64,
        )),
        "month" => Ok(Value::Number(
            parse_date_value(arg_or_null(args, 0), ctx.tz_offset_min)?.month as f64,
        )),
        "date" => Ok(Value::Number(
            parse_date_value(arg_or_null(args, 0), ctx.tz_offset_min)?.day as f64,
        )),
        "day" => {
            let dt = parse_date_value(arg_or_null(args, 0), ctx.tz_offset_min)?;
            let d = match weekday_sun0(dt.year, dt.month, dt.day) {
                0 => 7,
                x => x,
            };
            Ok(Value::Number(d as f64))
        }
        "timestamp" => {
            let dt = parse_date_value(arg_or_null(args, 0), ctx.tz_offset_min)?;
            Ok(Value::Number(dt.to_epoch_ms(ctx.tz_offset_min) as f64))
        }
        "parseDate" => {
            let a0 = arg_or_null(args, 0);
            let dt = parse_date_value(a0, ctx.tz_offset_min)?;
            if let Value::Str(s) = a0 {
                if is_date_only_str(s) {
                    return Ok(Value::Str(dt.format_calendar()));
                }
            }
            Ok(Value::Str(dt.to_iso_utc(ctx.tz_offset_min)))
        }
        "dateAdd" => {
            let unit = if args.len() > 2 {
                arg_or_null(args, 2).scalar()
            } else {
                "days".into()
            };
            let n = arg_or_null(args, 1).to_num()?;
            Ok(Value::Str(date_shift_str(
                arg_or_null(args, 0),
                n,
                &unit,
                ctx.tz_offset_min,
            )?))
        }
        "dateSubtract" => {
            let unit = if args.len() > 2 {
                arg_or_null(args, 2).scalar()
            } else {
                "days".into()
            };
            let n = -arg_or_null(args, 1).to_num()?;
            Ok(Value::Str(date_shift_str(
                arg_or_null(args, 0),
                n,
                &unit,
                ctx.tz_offset_min,
            )?))
        }
        "dateBetween" => {
            let unit = if args.len() > 2 {
                arg_or_null(args, 2).scalar()
            } else {
                "days".into()
            };
            Ok(Value::Number(date_between(
                arg_or_null(args, 0),
                arg_or_null(args, 1),
                &unit,
                ctx.tz_offset_min,
            )?))
        }
        "formatDate" => {
            let fmt = if args.len() > 1 {
                arg_or_null(args, 1).scalar()
            } else {
                "YYYY-MM-DD".into()
            };
            Ok(Value::Str(format_date(
                arg_or_null(args, 0),
                &fmt,
                ctx.tz_offset_min,
            )?))
        }
        "formatNumber" => {
            let x = arg_or_null(args, 0).to_num()?;
            let fmt = if args.len() > 1 {
                arg_or_null(args, 1).scalar()
            } else {
                "number".into()
            };
            let digits = if args.len() > 2 {
                arg_or_null(args, 2).to_num()?.floor().clamp(0.0, 12.0) as usize
            } else {
                2
            };
            Ok(Value::Str(format_number_en(x, &fmt, digits)))
        }
        _ => Err(FormulaError::runtime(format!("未知函数 {name}"))),
    }
}
