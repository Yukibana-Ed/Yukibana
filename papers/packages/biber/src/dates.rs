//! Biber::Date::Format and the date helpers of Biber::Utils
//! (`parse_date_range`, `parse_date_unspecified`, `parse_date`): ISO8601-2
//! dates as biblatex uses them.

use crate::fxhash::HashMap;

/// A successfully parsed date (one end of a range), with the parser state
/// biber reads from `$CONFIG_DATE_PARSERS{start|end}`.
#[derive(Clone, Debug, Default)]
pub struct ParsedDate {
    pub year: i64,
    pub month: u32,
    pub day: u32,
    pub hour: u32,
    pub minute: u32,
    pub second: u32,
    /// `None` for a floating time zone.
    pub timezone: Option<String>,
    pub missing_year: bool,
    pub missing_month: bool,
    pub missing_day: bool,
    pub missing_time: bool,
    pub approximate: bool,
    pub uncertain: bool,
    pub julian: bool,
    pub yeardivision: Option<String>,
    /// ASCII digit string -> original script digits.
    pub scriptmap: HashMap<String, String>,
}

impl ParsedDate {
    /// `resolvescript`: the date part in the digits of the source script.
    pub fn resolve(&self, dp: &str) -> String {
        self.scriptmap.get(dp).cloned().unwrap_or_else(|| dp.to_string())
    }

    /// `lc($dt->secular_era)`.
    pub fn era(&self) -> &'static str {
        if self.year <= 0 { "bce" } else { "ce" }
    }
}

/// The parse of a date field. `start`/`end`: `None` when the part did not
/// parse (Perl undef), `Some(None)` for an empty or open (`..`) part
/// (Perl 0), `Some(Some(d))` for a date.
#[derive(Clone, Debug, Default)]
pub struct DateRange {
    pub start: Option<Option<ParsedDate>>,
    pub end: Option<Option<ParsedDate>>,
    pub sep: bool,
    pub unspec: Option<String>,
    pub dateunknown: bool,
    pub enddateunknown: bool,
    /// The end parser's approximate/uncertain flags: biber's `_pre` sets
    /// them even when the end date then fails to parse.
    pub end_approximate: bool,
    pub end_uncertain: bool,
}

fn is_dash(c: char) -> bool {
    crate::utils::is_dash(c)
}

/// `parse_date_unspecified`: ISO8601-2 4.3 `X` forms into a range.
fn parse_date_unspecified(d: &str) -> Option<(String, String, &'static str)> {
    let c: Vec<char> = d.chars().collect();
    let dig = |r: std::ops::Range<usize>| r.clone().all(|i| c.get(i).is_some_and(|x| crate::unicode::is_digit(*x)));
    let s = |r: std::ops::Range<usize>| c[r].iter().collect::<String>();
    if c.len() == 4 && dig(0..3) && c[3] == 'X' {
        return Some((format!("{}0", s(0..3)), format!("{}9", s(0..3)), "yearindecade"));
    }
    if c.len() == 4 && dig(0..2) && c[2] == 'X' && c[3] == 'X' {
        return Some((format!("{}00", s(0..2)), format!("{}99", s(0..2)), "yearincentury"));
    }
    if c.len() == 7 && dig(0..4) && is_dash(c[4]) && c[5] == 'X' && c[6] == 'X' {
        return Some((format!("{}-01", s(0..4)), format!("{}-12", s(0..4)), "monthinyear"));
    }
    if c.len() == 10 && dig(0..4) && is_dash(c[4]) && dig(5..7) && is_dash(c[7]) && c[8] == 'X' && c[9] == 'X' {
        let y: i64 = s(0..4).parse().unwrap_or(0);
        let m = s(5..7);
        let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
        let days = match m.as_str() {
            "09" | "04" | "06" | "11" => "30",
            "02" => {
                if leap {
                    "29"
                } else {
                    "28"
                }
            }
            _ => "31",
        };
        return Some((format!("{}-{}-01", s(0..4), m), format!("{}-{}-{}", s(0..4), m, days), "dayinmonth"));
    }
    if c.len() == 10 && dig(0..4) && is_dash(c[4]) && c[5] == 'X' && c[6] == 'X' && is_dash(c[7]) && c[8] == 'X' && c[9] == 'X' {
        return Some((format!("{}-01-01", s(0..4)), format!("{}-12-31", s(0..4)), "dayinyear"));
    }
    None
}

/// `parse_date_range`. `julian`: the biblatex `julian` option with its
/// `gregorianstart` date. `seasons_only`: only the four seasons (codes
/// 21-24) are year divisions, as before biber 2.17.
pub fn parse_date_range(datestring: &str, julian: Option<(i64, u32, u32)>, seasons_only: bool) -> DateRange {
    let mut r = DateRange::default();
    // m|^([^/]+)?(/)?([^/]+)?$|
    let slashes = datestring.matches('/').count();
    if slashes > 1 {
        return r;
    }
    let (mut sd, mut sep, mut ed): (Option<String>, bool, Option<String>) = match datestring.split_once('/') {
        Some((a, b)) => (Some(a.to_string()).filter(|s| !s.is_empty()), true, Some(b.to_string()).filter(|s| !s.is_empty())),
        None => (Some(datestring.to_string()).filter(|s| !s.is_empty()), false, None),
    };
    let truthy = |s: &Option<String>| s.as_deref().is_some_and(|v| !v.is_empty() && v != "0");
    if !truthy(&sd) && !truthy(&ed) {
        return r;
    }
    if let Some(s) = sd.clone().filter(|s| s.contains('X')) {
        if let Some((a, b, u)) = parse_date_unspecified(&s) {
            sd = Some(a);
            sep = true;
            ed = Some(b);
            r.unspec = Some(u.to_string());
        }
    }
    if sep && !truthy(&sd) {
        r.dateunknown = true;
    }
    if sep && !truthy(&ed) {
        r.enddateunknown = true;
    }
    r.start = parse_date(sd.as_deref(), julian, seasons_only);
    r.end = parse_date(ed.as_deref(), julian, seasons_only);
    if let Some(e) = ed.as_deref().filter(|e| !e.is_empty() && *e != "0" && *e != "..") {
        (r.end_approximate, r.end_uncertain) = match &r.end {
            Some(Some(d)) => (d.approximate, d.uncertain),
            _ => pre_flags(e),
        };
    }
    r.sep = sep;
    r
}

/// `parse_date_start`/`parse_date_end` of one date string: `None` when it
/// does not parse, `Some(None)` when it is empty, `0` or open (`..`).
/// `seasons_only` as for `parse_date_range`.
pub fn parse_date_single(s: &str, julian: Option<(i64, u32, u32)>, seasons_only: bool) -> Option<Option<ParsedDate>> {
    parse_date(Some(s), julian, seasons_only)
}

fn parse_date(s: Option<&str>, julian: Option<(i64, u32, u32)>, seasons_only: bool) -> Option<Option<ParsedDate>> {
    let s = match s {
        None => return Some(None),
        Some(s) if s.is_empty() || s == "0" || s == ".." => return Some(None),
        Some(s) => s,
    };
    let mut d = parse_datetime(s, seasons_only)?;
    if let Some(gs) = julian {
        if !d.missing_month && !d.missing_day && (d.year, d.month, d.day) < gs {
            if d.second == 60 {
                // DateTime::Calendar::Julian refuses a leap second
                return None;
            }
            let (y, m, dd) = gregorian_to_julian(d.year, d.month, d.day);
            d.year = y;
            d.month = m;
            d.day = dd;
            d.julian = true;
        }
    }
    Some(Some(d))
}
/// Days since 1970-01-01 of a proleptic Gregorian date.

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m as i64 + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719_468
}

/// Proleptic Gregorian date to the Julian calendar date of the same day.
fn gregorian_to_julian(y: i64, m: u32, d: u32) -> (i64, u32, u32) {
    // Julian Day Number of the Gregorian date
    let jdn = days_from_civil(y, m, d) + 2440588;
    let c = jdn + 32082;
    let dd = (4 * c + 3).div_euclid(1461);
    let e = c - (1461 * dd).div_euclid(4);
    let mm = (5 * e + 2).div_euclid(153);
    let day = e - (153 * mm + 2).div_euclid(5) + 1;
    let month = mm + 3 - 12 * (mm / 10);
    let year = dd - 4800 + mm / 10;
    (year, month as u32, day as u32)
}

fn is_leap(y: i64) -> bool {
    (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
}

fn month_days(y: i64, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap(y) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

const YEARDIVISIONS: &[(&str, &str)] = &[
    ("21", "spring"),
    ("22", "summer"),
    ("23", "autumn"),
    ("24", "winter"),
    ("25", "springN"),
    ("26", "summerN"),
    ("27", "autumnN"),
    ("28", "winterN"),
    ("29", "springS"),
    ("30", "summerS"),
    ("31", "autumnS"),
    ("32", "winterS"),
    ("33", "Q1"),
    ("34", "Q2"),
    ("35", "Q3"),
    ("36", "Q4"),
    ("37", "QD1"),
    ("38", "QD2"),
    ("39", "QD3"),
    ("40", "S1"),
    ("41", "S2"),
];

/// The value of a run of decimal digits (any script), as Unicode::UCD's
/// `num` gives it; `None` when the run mixes scripts.
fn ucd_num(s: &str) -> Option<u64> {
    let mut zero: Option<u32> = None;
    let mut v: u64 = 0;
    for c in s.chars() {
        let d = decimal_value(c)?;
        let z = c as u32 - d;
        if zero.is_some_and(|zz| zz != z) {
            return None;
        }
        zero = Some(z);
        v = v.checked_mul(10)?.checked_add(d as u64)?;
    }
    Some(v)
}

fn decimal_value(c: char) -> Option<u32> {
    crate::unicode::digit_value(c)
}

/// The (approximate, uncertain) flags `_pre` sets for a date string.
fn pre_flags(input: &str) -> (bool, bool) {
    // s/^\s*(.+?)\s*\?\s*$/$1/ and the same for ~ and %
    let strip = |s: &str, ch: char| -> Option<String> {
        let t = s.trim_end_matches(crate::unicode::is_space).strip_suffix(ch)?;
        let t = t.trim_matches(crate::unicode::is_space);
        (!t.is_empty()).then(|| t.to_string())
    };
    let (mut a, mut u) = (false, false);
    let mut s = input.to_string();
    if let Some(t) = strip(&s, '?') {
        s = t;
        u = true;
    }
    if let Some(t) = strip(&s, '~') {
        s = t;
        a = true;
    }
    if strip(&s, '%').is_some() {
        a = true;
        u = true;
    }
    (a, u)
}

/// `parse_datetime` with the `_pre` preprocessing.
fn parse_datetime(input: &str, seasons_only: bool) -> Option<ParsedDate> {
    let mut d = ParsedDate::default();
    let mut s = input.to_string();
    // script mapping of non-ASCII digit runs
    let mut stoa: HashMap<String, String> = HashMap::default();
    {
        let mut run = String::new();
        let mut runs = Vec::new();
        for c in s.chars() {
            if crate::unicode::is_digit(c) {
                run.push(c);
            } else if !run.is_empty() {
                runs.push(std::mem::take(&mut run));
            }
        }
        if !run.is_empty() {
            runs.push(run);
        }
        for num in runs {
            let lnum = num.chars().count();
            let rnum = ucd_num(&num).unwrap_or(0);
            let anum = format!("{:0width$}", rnum, width = lnum);
            if num != anum {
                d.scriptmap.insert(anum.clone(), num.clone());
                d.scriptmap.insert(rnum.to_string(), num.clone());
                stoa.insert(num, anum);
            }
        }
    }
    if !stoa.is_empty() {
        let mut out = String::new();
        let mut run = String::new();
        for c in s.chars() {
            if crate::unicode::is_digit(c) {
                run.push(c);
            } else {
                if !run.is_empty() {
                    out.push_str(stoa.get(&run).map(String::as_str).unwrap_or(&run));
                    run.clear();
                }
                out.push(c);
            }
        }
        if !run.is_empty() {
            out.push_str(stoa.get(&run).map(String::as_str).unwrap_or(&run));
        }
        s = out;
    }
    let strip_suffix = |s: &str, ch: char| -> Option<String> {
        // s/^\s*(.+?)\s*\?\s*$/$1/
        let t = s.trim_end_matches(crate::unicode::is_space);
        let t = t.strip_suffix(ch)?;
        let t = t.trim_end_matches(crate::unicode::is_space).trim_start_matches(crate::unicode::is_space);
        if t.is_empty() { None } else { Some(t.to_string()) }
    };
    if let Some(t) = strip_suffix(&s, '?') {
        s = t;
        d.uncertain = true;
    }
    if let Some(t) = strip_suffix(&s, '~') {
        s = t;
        d.approximate = true;
    }
    if let Some(t) = strip_suffix(&s, '%') {
        s = t;
        d.uncertain = true;
        d.approximate = true;
    }
    if let Some(t) = s.strip_suffix('Z') {
        s = t.to_string();
        d.timezone = Some("UTC".into());
    } else {
        let b = s.as_bytes();
        let n = b.len();
        if n >= 6 && (b[n - 6] == b'+' || b[n - 6] == b'-') && b[n - 5].is_ascii_digit() && b[n - 4].is_ascii_digit() && b[n - 3] == b':' && b[n - 2].is_ascii_digit() && b[n - 1].is_ascii_digit() {
            // DateTime::TimeZone: a zero offset is UTC; minutes past 59 are no offset (the date does not parse)
            let (hours, minutes) = (&s[n - 5..n - 3], &s[n - 2..]);
            if minutes > "59" {
                return None;
            }
            d.timezone = Some(if hours == "00" && minutes == "00" { "UTC".to_string() } else { s[n - 6..].to_string() });
            s.truncate(n - 6);
        }
    }
    {
        // s/^(-?\d{4})-(2[1-9]|3\d|4[01])$/$1/
        let neg = s.starts_with('-');
        let body = if neg { &s[1..] } else { &s[..] };
        let bb = body.as_bytes();
        if bb.len() == 7 && bb[..4].iter().all(u8::is_ascii_digit) && bb[4] == b'-' {
            let code = &body[5..7];
            let divisions = if seasons_only { &YEARDIVISIONS[..4] } else { YEARDIVISIONS };
            if let Some((_, yd)) = divisions.iter().find(|(k, _)| *k == code) {
                d.yeardivision = Some(yd.to_string());
                s = format!("{}{}", if neg { "-" } else { "" }, &body[..4]);
            }
        }
    }
    let len = s.chars().count();
    let b = s.as_bytes();
    let neg = s.starts_with('-');
    let o = if neg { 1 } else { 0 };
    let digits = |r: std::ops::Range<usize>| r.clone().all(|i| b.get(i).is_some_and(u8::is_ascii_digit));
    let num = |r: std::ops::Range<usize>| -> i64 { s[r].parse().unwrap_or(0) };
    let year = |n: i64| if neg { -n } else { n };
    let ok;
    if [19, 20, 23, 24].contains(&len) && digits(o..o + 4) && b.get(o + 4) == Some(&b'-') && digits(o + 5..o + 7) && b.get(o + 7) == Some(&b'-') && digits(o + 8..o + 10) && b.get(o + 10) == Some(&b'T') && digits(o + 11..o + 13) && b.get(o + 13) == Some(&b':') && digits(o + 14..o + 16) && b.get(o + 16) == Some(&b':') && digits(o + 17..o + 19) && (b.len() == o + 19 || (b.len() == o + 23 && b[o + 19] == b'.' && digits(o + 20..o + 23))) {
        d.year = year(num(o..o + 4));
        d.month = num(o + 5..o + 7) as u32;
        d.day = num(o + 8..o + 10) as u32;
        d.hour = num(o + 11..o + 13) as u32;
        d.minute = num(o + 14..o + 16) as u32;
        d.second = num(o + 17..o + 19) as u32;
        ok = true;
    } else if [10, 11].contains(&len) && b.len() == o + 10 && digits(o..o + 4) && b[o + 4] == b'-' && digits(o + 5..o + 7) && b[o + 7] == b'-' && digits(o + 8..o + 10) {
        d.year = year(num(o..o + 4));
        d.month = num(o + 5..o + 7) as u32;
        d.day = num(o + 8..o + 10) as u32;
        d.missing_time = true;
        ok = true;
    } else if [7, 8].contains(&len) && b.len() == o + 7 && digits(o..o + 4) && b[o + 4] == b'-' && digits(o + 5..o + 7) {
        d.year = year(num(o..o + 4));
        d.month = num(o + 5..o + 7) as u32;
        d.day = 1;
        d.missing_day = true;
        d.missing_time = true;
        ok = true;
    } else if [4, 5].contains(&len) && b.len() == o + 4 && digits(o..o + 4) {
        d.year = year(num(o..o + 4));
        d.month = 1;
        d.day = 1;
        d.missing_month = true;
        d.missing_day = true;
        d.missing_time = true;
        ok = true;
    } else if s.starts_with('Y') && {
        let r = &s[1..];
        let (n, digs) = if let Some(x) = r.strip_prefix('-') { (true, x) } else { (false, r) };
        let _ = n;
        digs.len() >= 5 && digs.bytes().all(|c| c.is_ascii_digit())
    } {
        let r = &s[1..];
        let v: i64 = r.parse().ok()?;
        d.year = v;
        d.month = 1;
        d.day = 1;
        d.missing_month = true;
        d.missing_day = true;
        d.missing_time = true;
        ok = true;
    } else {
        ok = false;
    }
    if !ok {
        return None;
    }
    // DateTime validation
    if !(1..=12).contains(&d.month) || d.day < 1 || d.day > month_days(d.year, d.month) || d.hour > 23 || d.minute > 59 || d.second > 61 {
        return None;
    }
    if d.missing_time && d.timezone.is_some() {
        // a time zone without a time still sets the zone
    }
    Some(d)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn julian_conversion() {
        assert_eq!(gregorian_to_julian(1582, 10, 15), (1582, 10, 5));
        assert_eq!(gregorian_to_julian(2000, 1, 1), (1999, 12, 19));
    }

    #[test]
    fn ranges() {
        let r = parse_date_range("2004-04-05/2004-07", None, false);
        assert!(r.sep);
        let s = r.start.unwrap().unwrap();
        assert_eq!((s.year, s.month, s.day), (2004, 4, 5));
        let e = r.end.unwrap().unwrap();
        assert!(e.missing_day);
        let r = parse_date_range("199X", None, false);
        assert_eq!(r.unspec.as_deref(), Some("yearindecade"));
        let r = parse_date_range("2004-13", None, false);
        assert!(r.start.is_none());
        // ".." is an open start, which biber does not flag as unknown
        assert!(!parse_date_range("../2004", None, false).dateunknown);
        assert!(parse_date_range("/2004", None, false).dateunknown);
    }
}
