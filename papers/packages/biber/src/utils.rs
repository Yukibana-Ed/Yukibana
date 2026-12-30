//! Ports of Biber::Utils string helpers. Functions that read options in Perl
//! take the compiled option values as arguments here.

use std::sync::OnceLock;

use crate::regex::PerlRegex;
use crate::unicode::{is_dash_punct, is_letter, is_mark, is_punct, is_space, is_symbol, nfkd};

fn re(p: &'static str) -> &'static regex::Regex {
    // Callers keep one OnceLock each; this helper only compiles.
    Box::leak(Box::new(regex::Regex::new(p).expect("static regex")))
}

macro_rules! static_re {
    ($name:ident, $p:expr) => {
        fn $name() -> &'static regex::Regex {
            static R: OnceLock<&'static regex::Regex> = OnceLock::new();
            R.get_or_init(|| re($p))
        }
    };
}

static_re!(re_latex_macro, r"\\[A-Za-z]+");
static_re!(re_ws_run, r"\s+");

/// Perl's `looks_like_number`: true for decimal integers and floats with
/// optional sign, exponent, surrounding whitespace (leading only, and a
/// trailing newline), and for Inf/NaN spellings.
pub fn looks_like_number(s: &str) -> bool {
    let t = s.trim_start_matches(|c: char| c.is_ascii_whitespace());
    let t = t.strip_suffix('\n').unwrap_or(t);
    let t = t.strip_prefix(['+', '-']).unwrap_or(t);
    if t.is_empty() {
        return false;
    }
    let l = t.to_ascii_lowercase();
    if l == "inf" || l == "infinity" || l == "nan" {
        return true;
    }
    let b = t.as_bytes();
    let mut i = 0;
    let mut digits = 0;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
        digits += 1;
    }
    if i < b.len() && b[i] == b'.' {
        i += 1;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
            digits += 1;
        }
    }
    if digits == 0 {
        return false;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let st = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == st {
            return false;
        }
    }
    i == b.len()
}

/// Perl's numeric value of a string: the longest numeric prefix after
/// leading whitespace, 0 when there is none.
pub fn perl_num(s: &str) -> f64 {
    let t = s.trim_start();
    let b = t.as_bytes();
    let mut i = 0;
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        i += 1;
    }
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    if i < b.len() && b[i] == b'.' {
        i += 1;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        let save = i;
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let st = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == st {
            i = save;
        }
    }
    t[..i].parse::<f64>().unwrap_or(0.0)
}

/// Format a number the way Perl stringifies it (integers without a point,
/// other values with up to 15 significant digits).
pub fn perl_num_str(n: f64) -> String {
    if n.fract() == 0.0 && n.abs() < 1e15 {
        format!("{}", n as i64)
    } else {
        let s = format!("{:.15}", n);
        let s = s.trim_end_matches('0').trim_end_matches('.');
        s.to_string()
    }
}

/// `split(/\s*,\s*/, $s)` with Perl's removal of trailing empty fields.
pub fn split_comma(s: &str) -> Vec<String> {
    static R: OnceLock<regex::Regex> = OnceLock::new();
    let r = R.get_or_init(|| regex::Regex::new(r"\s*,\s*").expect("static"));
    let mut v: Vec<String> = r.split(s).map(str::to_string).collect();
    while v.last().is_some_and(String::is_empty) {
        v.pop();
    }
    v
}

/// Map a babel/polyglossia language name to a BCP47 tag (`locale2bcp47`).
/// Returns the input when there is no mapping.
pub fn locale2bcp47(l: &str) -> String {
    crate::locales::LOCALE_MAP.iter().find(|(k, _)| *k == l).map(|(_, v)| v.to_string()).unwrap_or_else(|| l.to_string())
}

/// Map a BCP47 tag to a babel/polyglossia language name (`bcp472locale`).
pub fn bcp472locale(l: &str) -> String {
    crate::locales::LOCALE_MAP_R.iter().find(|(k, _)| *k == l).map(|(_, v)| v.to_string()).unwrap_or_else(|| l.to_string())
}

/// `strip_noinit`: delete each noinit regex, then reduce macros
/// `\foo{x}` to `x` and a lone `{}` to nothing.
pub fn strip_noinit(s: &str, noinit: &[PerlRegex]) -> String {
    if s.is_empty() {
        return String::new();
    }
    if noinit.is_empty() {
        return s.to_string();
    }
    let mut st = s.to_string();
    for r in noinit {
        st = r.delete_all(&st);
    }
    static R: OnceLock<regex::Regex> = OnceLock::new();
    let r = R.get_or_init(|| regex::Regex::new(r"\\[A-Za-z]+\s*(\{([^\}]*)?\})?").expect("static"));
    let st = r.replace_all(&st, |c: &regex::Captures| c.get(2).map(|m| m.as_str().to_string()).unwrap_or_default()).into_owned();
    if st == "{}" { String::new() } else { st }
}

/// Apply the regexes selected for a field (`strip_nosort`,
/// `strip_nonamestring`): `rules` holds (field-or-set name, regex) and
/// `sets` resolves datafield set names to their members.
pub fn strip_by_field(s: &str, field: &str, rules: &[(&str, &PerlRegex)], sets: &dyn Fn(&str) -> Option<Vec<String>>) -> String {
    if s.is_empty() {
        return String::new();
    }
    if rules.is_empty() {
        return s.to_string();
    }
    let ff = crate::unicode::fc(field);
    let mut st = s.to_string();
    let mut any = false;
    let mut res: Vec<&PerlRegex> = Vec::new();
    for (n, r) in rules {
        if crate::unicode::fc(n) == ff {
            res.push(*r);
        } else if let Some(set) = sets(&crate::unicode::lc(n))
            && set.iter().any(|m| crate::unicode::fc(m) == ff)
        {
            res.push(*r);
        }
    }
    for r in res {
        any = true;
        st = r.delete_all(&st);
    }
    if any { st } else { s.to_string() }
}

/// `s/([^\\])~/$1 /g`, which (being global and non-overlapping) leaves
/// the second of two adjacent ties alone.
pub fn tie_to_space(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if i + 1 < chars.len() && chars[i] != '\\' && chars[i + 1] == '~' {
            out.push(chars[i]);
            out.push(' ');
            i += 2;
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}

fn trim_collapse(s: &str) -> String {
    let t = s.trim_matches(is_space);
    re_ws_run().replace_all(t, " ").into_owned()
}

/// Perl `\s` trim for strings that may hold Unicode spaces.
pub fn perl_trim(s: &str) -> &str {
    s.trim_matches(is_space)
}

/// `normalise_string_label`.
pub fn normalise_string_label(s: &str, nolabel: &[std::rc::Rc<PerlRegex>]) -> String {
    if s.is_empty() {
        return String::new();
    }
    let mut st = re_latex_macro().replace_all(s, "").into_owned();
    st = tie_to_space(&st);
    for r in nolabel {
        st = r.delete_all(&st);
    }
    trim_collapse(&st)
}

/// `normalise_string_sort` (after `strip_nosort`, which the caller applies).
pub fn normalise_string_sort_stripped(s: &str) -> String {
    if s.is_empty() {
        return String::new();
    }
    let st = tie_to_space(s);
    let st = re_latex_macro().replace_all(&st, "").into_owned();
    let st: String = st.chars().filter(|c| *c != '{' && *c != '}').collect();
    trim_collapse(&st)
}

fn is_control(c: char) -> bool {
    use unicode_general_category::{GeneralCategory as G, get_general_category};
    matches!(get_general_category(c), G::Control | G::Format | G::Surrogate | G::PrivateUse | G::Unassigned)
}

/// `normalise_string` (returns '' for Perl-false input, including "0").
pub fn normalise_string(s: &str) -> String {
    if s.is_empty() || s == "0" {
        return String::new();
    }
    normalise_string_common(&tie_to_space(s))
}

/// `normalise_string_common`.
pub fn normalise_string_common(s: &str) -> String {
    let st = re_latex_macro().replace_all(s, "").into_owned();
    let st: String = st.chars().filter(|&c| !(is_punct(c) || is_symbol(c) || is_control(c))).collect();
    trim_collapse(&st)
}

/// `normalise_string_hash`.
pub fn normalise_string_hash(s: &str) -> String {
    if s.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '\\' && i + 1 < chars.len() {
            if is_letter(chars[i + 1]) {
                let mut j = i + 1;
                while j < chars.len() && is_letter(chars[j]) {
                    out.push(chars[j]);
                    j += 1;
                }
                out.push(':');
                while j < chars.len() && is_space(chars[j]) {
                    j += 1;
                }
                i = j;
                continue;
            }
            out.push_str(&(chars[i + 1] as u32).to_string());
            out.push(':');
            let mut j = i + 2;
            while j < chars.len() && is_space(chars[j]) {
                j += 1;
            }
            i = j;
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out.chars().filter(|&c| !(c == '{' || c == '}' || c == '~' || c == '.' || is_space(c))).collect()
}

/// `normalise_string_underscore`.
pub fn normalise_string_underscore(s: &str) -> String {
    if s.is_empty() {
        return String::new();
    }
    let st = normalise_string(&tie_to_space(s));
    re_ws_run().replace_all(&st, "_").into_owned()
}

/// `escape_label`.
pub fn escape_label(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '_' | '^' | '$' | '#' | '%' | '&' => {
                out.push('\\');
                out.push(c);
            }
            '~' => out.push_str("{\\textasciitilde}"),
            '>' => out.push_str("{\\textgreater}"),
            '<' => out.push_str("{\\textless}"),
            _ => out.push(c),
        }
    }
    out
}

/// `unescape_label`.
pub fn unescape_label(s: &str) -> String {
    static R: OnceLock<regex::Regex> = OnceLock::new();
    let r = R.get_or_init(|| regex::Regex::new(r"\\([_\^\$\~\#\%\&])").expect("static"));
    let st = r.replace_all(s, "$1").into_owned();
    st.replace("{\\textasciitilde}", "~").replace("{\\textgreater}", ">").replace("{\\textless}", "<")
}

/// Text::Balanced `extract_bracketed($s, '{}')`: the leading balanced
/// `{...}` group after optional whitespace (backslash escapes a brace).
fn extract_bracketed(s: &str) -> Option<&str> {
    let t = s.trim_start_matches(is_space);
    if !t.starts_with('{') {
        return None;
    }
    let mut depth = 0i32;
    let mut esc = false;
    for (i, c) in t.char_indices() {
        if esc {
            esc = false;
            continue;
        }
        match c {
            '\\' => esc = true,
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(&t[..=i]);
                }
            }
            _ => {}
        }
    }
    None
}

/// `remove_outer`: strip one pair of outer braces when the whole string is
/// a single balanced group. Returns (stripped, string).
pub fn remove_outer(s: &str) -> (bool, String) {
    match extract_bracketed(s) {
        Some(g) if g == s => {
            if s.len() > 2 {
                (true, s[1..s.len() - 1].to_string())
            } else {
                (false, s.to_string())
            }
        }
        _ => (false, s.to_string()),
    }
}

/// `remove_outer` before 2.19: refuses only strings with `}\s*{` in them,
/// then strips a leading `{` and trailing `}` around at least one
/// character, balanced or not. Returns whether it stripped, and the string.
pub fn remove_outer_legacy(s: &str) -> (bool, String) {
    static R: OnceLock<regex::Regex> = OnceLock::new();
    let r = R.get_or_init(|| regex::Regex::new(r"\}\s*\{").expect("static"));
    if !r.is_match(s) && s.len() > 2 && s.starts_with('{') && s.ends_with('}') {
        return (true, s[1..s.len() - 1].to_string());
    }
    (false, s.to_string())
}

/// `has_outer`.
pub fn has_outer(s: &str) -> bool {
    static R: OnceLock<regex::Regex> = OnceLock::new();
    let r = R.get_or_init(|| regex::Regex::new(r"\}\s*\{").expect("static"));
    if r.is_match(s) {
        return false;
    }
    s.len() > 2 && s.starts_with('{') && s.ends_with('}')
}

/// `ucinit`.
pub fn ucinit(s: &str) -> String {
    let l = crate::unicode::lc(s);
    let mut out = String::with_capacity(l.len());
    let mut prev_word = false;
    for c in l.chars() {
        let w = crate::unicode::is_word(c);
        if w && !prev_word && unicode_general_category::get_general_category(c) == unicode_general_category::GeneralCategory::LowercaseLetter {
            out.push_str(&crate::unicode::uc(&c.to_string()));
        } else {
            out.push(c);
        }
        prev_word = w;
    }
    out
}

/// `inits`: split an initials string into its parts.
pub fn inits(s: &str) -> Vec<String> {
    let mut st = s.to_string();
    if let Some(p) = st.find(['{', '}']) {
        st.remove(p);
    }
    let mut parts = Vec::new();
    let mut cur = String::new();
    let mut prev = '\0';
    for c in st.chars() {
        if c == '~' && prev != '\\' {
            parts.push(std::mem::take(&mut cur));
        } else {
            cur.push(c);
        }
        prev = c;
    }
    parts.push(cur);
    while parts.last().is_some_and(String::is_empty) {
        parts.pop();
    }
    parts
        .into_iter()
        .map(|p| {
            let mut p = p;
            if p.chars().last().is_some_and(is_dash_punct) {
                p.pop();
            }
            p
        })
        .collect()
}

/// `join_name`: spaces and ties become biblatex delimiter macros.
pub fn join_name(s: &str) -> String {
    // s/(?<!\\\S)\s+/\\bibnamedelimb /g
    let chars: Vec<char> = s.chars().collect();
    let mut a = String::with_capacity(s.len() + 16);
    let mut i = 0;
    while i < chars.len() {
        if is_space(chars[i]) {
            let blocked = i >= 2 && chars[i - 2] == '\\' && !is_space(chars[i - 1]);
            if !blocked {
                while i < chars.len() && is_space(chars[i]) {
                    i += 1;
                }
                a.push_str("\\bibnamedelimb ");
                continue;
            }
        }
        a.push(chars[i]);
        i += 1;
    }
    // s/(?<!\\)~/\\bibnamedelima /g
    let mut b = String::with_capacity(a.len() + 16);
    let mut prev = '\0';
    for c in a.chars() {
        if c == '~' && prev != '\\' {
            b.push_str("\\bibnamedelima ");
        } else {
            b.push(c);
        }
        prev = c;
    }
    // s/(?<=\.)\\bibnamedelim[ab]/\\bibnamedelimi/g
    b.replace(".\\bibnamedelima", ".\\bibnamedelimi").replace(".\\bibnamedelimb", ".\\bibnamedelimi")
}

/// `gen_initials`: first grapheme (two when the first is a diacritic) of
/// each string, recursing on dash-separated compounds.
pub fn gen_initials(strings: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for s in strings {
        let braced = s.len() >= 3 && s.starts_with('{') && s.ends_with('}');
        let chars: Vec<char> = s.chars().collect();
        let mut has_inner_dash = false;
        for w in chars.windows(3) {
            if w[0] != '{' && is_dash(w[1]) && w[2] != '}' {
                has_inner_dash = true;
                break;
            }
        }
        if !braced && has_inner_dash {
            let parts: Vec<String> = s.split(is_dash).map(str::to_string).collect();
            out.push(gen_initials(&parts).join("-"));
        } else {
            let st = s.trim_start_matches('{');
            let g: Vec<&str> = crate::gcstring::graphemes(st);
            let first = g.first().copied().unwrap_or("");
            if first.chars().next().is_some_and(is_diacritic) {
                out.push(g.iter().take(2).copied().collect());
            } else {
                out.push(first.to_string());
            }
        }
    }
    out
}

/// Unicode `\p{Dash}`.
pub fn is_dash(c: char) -> bool {
    matches!(
        c,
        '-' | '\u{58A}'
            | '\u{5BE}'
            | '\u{1400}'
            | '\u{1806}'
            | '\u{2010}'..='\u{2015}'
            | '\u{2053}'
            | '\u{207B}'
            | '\u{208B}'
            | '\u{2212}'
            | '\u{2E17}'
            | '\u{2E1A}'
            | '\u{2E3A}'
            | '\u{2E3B}'
            | '\u{2E40}'
            | '\u{301C}'
            | '\u{3030}'
            | '\u{30A0}'
            | '\u{FE31}'
            | '\u{FE32}'
            | '\u{FE58}'
            | '\u{FE63}'
            | '\u{FF0D}'
    )
}

/// Unicode `\p{Dia}` (approximation: combining marks plus spacing
/// modifier symbols and a few ASCII diacritics).
pub fn is_diacritic(c: char) -> bool {
    is_mark(c) || matches!(c, '^' | '`' | '\u{A8}' | '\u{AF}' | '\u{B4}' | '\u{B7}' | '\u{B8}' | '\u{2B0}'..='\u{36F}')
}

/// `join_name_parts`.
pub fn join_name_parts(parts: &[String]) -> String {
    match parts.len() {
        0 => String::new(),
        1 => parts[0].clone(),
        2 => format!("{}~{}", parts[0], parts[1]),
        n => {
            let mut s = parts[0].clone();
            s.push_str(if crate::gcstring::gc_len(&parts[0]) < 3 { "~" } else { " " });
            s.push_str(&parts[1..n - 1].join(" "));
            s.push('~');
            s.push_str(&parts[n - 1]);
            s
        }
    }
}

/// `tzformat`.
pub fn tzformat(tz: &str) -> String {
    static R: OnceLock<regex::Regex> = OnceLock::new();
    let r = R.get_or_init(|| regex::Regex::new(r"^([+-])(\d{2}):?(\d{2})?").expect("static"));
    if let Some(c) = r.captures(tz) {
        let m3 = c.get(3).map(|m| m.as_str()).unwrap_or("");
        let tail = if !m3.is_empty() && m3 != "0" && m3 != "00" || m3 == "00" { format!("\\bibtzminsep {}", m3) } else { String::new() };
        // Perl: ($3 ? ...) - "00" is true, "" is false.
        let tail = if m3.is_empty() { String::new() } else { tail };
        format!("{}{}{}", &c[1], &c[2], tail)
    } else if tz == "UTC" {
        "Z".to_string()
    } else {
        tz.to_string()
    }
}

/// `appendstrict_check`.
pub fn appendstrict_check(strict: bool, orig: &str, val: &str) -> String {
    if strict && (orig.is_empty() || orig == "0") { String::new() } else { format!("{}{}", orig, val) }
}

fn roman_value(c: char) -> Option<u32> {
    Some(match c.to_ascii_uppercase() {
        'I' => 1,
        'V' => 5,
        'X' => 10,
        'L' => 50,
        'C' => 100,
        'D' => 500,
        'M' => 1000,
        _ => return None,
    })
}

/// Roman::isroman (strict roman numeral up to 3999).
fn isroman(s: &str) -> bool {
    static R: OnceLock<regex::Regex> = OnceLock::new();
    let r = R.get_or_init(|| regex::Regex::new(r"(?i)^M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$").expect("static"));
    !s.is_empty() && r.is_match(s)
}

fn roman2int(s: &str) -> i64 {
    let v: Vec<u32> = s.chars().filter_map(roman_value).collect();
    let mut t: i64 = 0;
    for i in 0..v.len() {
        if i + 1 < v.len() && v[i] < v[i + 1] {
            t -= v[i] as i64;
        } else {
            t += v[i] as i64;
        }
    }
    t
}

/// `rangelen`: the total length of a range list, -1 when unknown.
///
/// `fill_zero_digits` is biber before 2.24 (`next if $n[$i]`): a `0` digit
/// of an abbreviated end is replaced by the start's digit too.
pub fn rangelen(ranges: &[(String, Option<String>)], fill_zero_digits: bool) -> i64 {
    let num_re = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_numeric() || "iIvVxXlLcCdDmM".contains(c));
    let mut rl: f64 = 0.0;
    for (m, n) in ranges {
        if !m.is_empty() && m != "0" && num_re(m) {
            let m = nfkd(m);
            match n {
                Some(n) if !n.is_empty() && n != "0" && num_re(n) => {
                    let n = nfkd(n);
                    let ms = if isroman(&m) { roman2int(&m).to_string() } else { m.clone() };
                    let ns = if isroman(&n) { roman2int(&n).to_string() } else { n.clone() };
                    if !(looks_like_number(&ns) && looks_like_number(&ms)) {
                        return -1;
                    }
                    let mut nv = perl_num(&ns);
                    let mv = perl_num(&ms);
                    if nv < mv {
                        let mr: Vec<char> = ms.chars().rev().collect();
                        let mut nr: Vec<char> = ns.chars().rev().collect();
                        for (i, c) in mr.iter().enumerate() {
                            if i >= nr.len() {
                                nr.push(*c);
                            } else if fill_zero_digits && nr[i] == '0' {
                                nr[i] = *c;
                            }
                        }
                        let s: String = nr.into_iter().rev().collect();
                        nv = perl_num(&s);
                    }
                    rl += (nv - mv) + 1.0;
                }
                Some(_) => return -1,
                None => rl += 1.0,
            }
        } else {
            return -1;
        }
    }
    rl as i64
}

/// `parse_range` regex: `\A\s*(\P{Pd}+)?\s*(\p{Pd})*\s*(\P{Pd}+)?\s*\z`
/// with /x. Returns (start, dash-present, end) or None when no match.
pub fn parse_range_parts(s: &str) -> Option<(Option<String>, bool, Option<String>)> {
    static R: OnceLock<fancy_regex::Regex> = OnceLock::new();
    let r = R.get_or_init(|| fancy_regex::Regex::new(r"(?s)\A\s*(\P{Pd}+)?\s*(\p{Pd})*\s*(\P{Pd}+)?\s*\z").expect("static"));
    let c = r.captures(s).ok()??;
    Some((c.get(1).map(|m| m.as_str().to_string()), c.get(2).is_some(), c.get(3).map(|m| m.as_str().to_string())))
}

/// `process_backendin` with a list result (biblatex sends lists only for
/// the keys we use).
pub fn process_backendin(bin: &str) -> Vec<String> {
    split_comma(bin)
}

/// Biber's `_bool_norm`.
pub fn bool_norm(b: &str) -> bool {
    if b.is_empty() || b == "0" {
        return false;
    }
    let l = b.to_ascii_lowercase();
    l.contains("true") || l.contains('1')
}

/// `md5_hex` of the UTF-8 bytes.
pub fn md5_hex(s: &str) -> String {
    use md5::{Digest, Md5};
    let d = Md5::digest(s.as_bytes());
    let mut o = String::with_capacity(32);
    for b in d {
        o.push_str(&format!("{:02x}", b));
    }
    o
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers() {
        assert!(looks_like_number("12"));
        assert!(looks_like_number("1.5e3"));
        assert!(!looks_like_number("12a"));
        assert!(!looks_like_number(""));
        assert_eq!(perl_num("12abc"), 12.0);
    }

    #[test]
    fn names() {
        assert_eq!(join_name("Jean Pierre"), "Jean\\bibnamedelimb Pierre");
        assert_eq!(join_name("J.~P."), "J.\\bibnamedelimi P.");
        assert_eq!(remove_outer("{ab}"), (true, "ab".to_string()));
        assert_eq!(remove_outer("{a}{b}"), (false, "{a}{b}".to_string()));
        assert_eq!(gen_initials(&["Jean-Pierre".to_string()]), vec!["J-P".to_string()]);
    }

    #[test]
    fn hash() {
        assert_eq!(normalise_string_hash("{\\v S}mith"), "v:Smith");
        assert_eq!(normalise_string_hash("Doe, J."), "Doe,J");
    }
}

/// The value of an option for each item of a list whose items may set it
/// for themselves (per-name options): the item's own value, or `base`.
/// With `persist` (before biber 2.24, `per_name_options_persist`) an item's
/// own value also stays in force for the items after it. Returns one value
/// per item, in order.
pub fn per_item_values<'a>(own: impl IntoIterator<Item = Option<&'a str>>, base: &str, persist: bool) -> Vec<String> {
    let mut cur = base.to_string();
    own.into_iter()
        .map(|o| match o {
            Some(v) if persist => {
                cur = v.to_string();
                cur.clone()
            }
            Some(v) => v.to_string(),
            None => cur.clone(),
        })
        .collect()
}

/// `process_comment`: re-instate the line breaks of JabRef's structured
/// comments.
pub fn process_comment(c: &str) -> String {
    if !c.contains("jabref-meta:") {
        return c.to_string();
    }
    static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let r = R.get_or_init(|| regex::Regex::new(r"([:;])\s(\d)").expect("static"));
    let mut s = r.replace_all(c, "$1\n$2").into_owned();
    s.push('\n');
    s
}

/// Perl truthiness of a string: false for "" and "0".
pub fn perl_true(s: &str) -> bool {
    !s.is_empty() && s != "0"
}
