//! LaTeX::Recode: conversion between LaTeX macros and Unicode characters,
//! driven by `recode_data.xml` (biber's own data file).
//!
//! The Perl module does this with large alternation regexes, two of them
//! "variable-length lookbehind" tricks and one with code-block conditionals;
//! here each substitution is a hand-written scanner with the same matching
//! rules (ordered alternation with backtracking, global non-overlapping
//! replacement over the original string).

use crate::fxhash::HashMap;
use std::sync::{Mutex, OnceLock};

use crate::unicode::{grapheme_at, is_letter, is_mark, is_space, is_word, nfd};

const RECODE_DATA: &str = include_str!("../data/recode_data.xml");

const TYPES: [&str; 9] = ["letters", "diacritics", "punctuation", "symbols", "negatedsymbols", "superscripts", "cmdsuperscripts", "dings", "greek"];

/// One map type of a set: the map and its keys in alternation order.
#[derive(Debug, Default)]
struct TypeMap {
    map: HashMap<String, String>,
    /// keys in regex alternation order
    keys: Vec<String>,
    /// keys grouped by first char for fast matching, each in alternation order
    by_first: HashMap<char, Vec<usize>>,
}

impl TypeMap {
    fn finish(&mut self, longest_first: bool) {
        let mut keys: Vec<String> = self.map.keys().cloned().collect();
        if longest_first {
            // Perl: sort { length($b) <=> length($a) } keys; ties can't both match
            keys.sort_by(|a, b| b.chars().count().cmp(&a.chars().count()).then(a.cmp(b)));
        } else {
            keys.sort();
        }
        self.by_first.clear();
        for (i, k) in keys.iter().enumerate() {
            if let Some(c) = k.chars().next() {
                self.by_first.entry(c).or_default().push(i);
            }
        }
        self.keys = keys;
    }

    /// Keys (in alternation order) that occur at `s[i..]`.
    fn candidates<'a>(&'a self, s: &'a str, i: usize) -> impl Iterator<Item = &'a str> + 'a {
        let first = s[i..].chars().next();
        let idx: &[usize] = match first.and_then(|c| self.by_first.get(&c)) {
            Some(v) => v,
            None => &[],
        };
        idx.iter().map(move |&k| self.keys[k].as_str()).filter(move |k| s[i..].starts_with(k))
    }
}

#[derive(Debug, Default)]
struct DecodeSet {
    types: HashMap<&'static str, TypeMap>,
}

#[derive(Debug, Default)]
struct EncodeSet {
    types: HashMap<&'static str, TypeMap>,
    raw: HashMap<String, bool>,
}

fn sets_of(maps: roxmltree::Node) -> Vec<String> {
    maps.attribute("set").unwrap_or("").split(',').map(|s| s.trim().to_string()).collect()
}

fn child_text<'a>(n: roxmltree::Node<'a, 'a>, name: &str) -> Option<(String, roxmltree::Node<'a, 'a>)> {
    n.children().find(|c| c.has_tag_name(name)).map(|c| (c.text().unwrap_or("").to_string(), c))
}

fn build_decode(set: &str) -> DecodeSet {
    let doc = roxmltree::Document::parse(RECODE_DATA).expect("recode_data.xml");
    let root = doc.root_element();
    let mut ds = DecodeSet::default();
    let excludes: Vec<String> = root.children().filter(|c| c.has_tag_name("decode_exclude")).flat_map(|d| d.children().filter(|c| c.has_tag_name("char")).map(|c| nfd(c.text().unwrap_or("")))).collect();
    for ty in TYPES {
        let mut tm: Option<TypeMap> = None;
        for maps in root.children().filter(|c| c.has_tag_name("maps") && c.attribute("type") == Some(ty)) {
            if !sets_of(maps).iter().any(|s| s == set) {
                continue;
            }
            let t = tm.get_or_insert_with(TypeMap::default);
            for m in maps.children().filter(|c| c.has_tag_name("map")) {
                if let (Some((from, _)), Some((to, _))) = (child_text(m, "from"), child_text(m, "to")) {
                    t.map.insert(nfd(&from), nfd(&to));
                }
            }
        }
        if let Some(mut t) = tm {
            for e in &excludes {
                t.map.remove(e);
            }
            t.finish(true);
            ds.types.insert(ty, t);
        }
    }
    ds
}

fn build_encode(set: &str) -> EncodeSet {
    let doc = roxmltree::Document::parse(RECODE_DATA).expect("recode_data.xml");
    let root = doc.root_element();
    let mut es = EncodeSet::default();
    let excludes: Vec<String> = root.children().filter(|c| c.has_tag_name("encode_exclude")).flat_map(|d| d.children().filter(|c| c.has_tag_name("char")).map(|c| nfd(c.text().unwrap_or("")))).collect();
    for ty in TYPES {
        let mut tm: Option<TypeMap> = None;
        for maps in root.children().filter(|c| c.has_tag_name("maps") && c.attribute("type") == Some(ty)) {
            if !sets_of(maps).iter().any(|s| s == set) {
                continue;
            }
            let t = tm.get_or_insert_with(TypeMap::default);
            let all: Vec<_> = maps.children().filter(|c| c.has_tag_name("map")).collect();
            for m in &all {
                if let (Some((from, _)), Some((to, _))) = (child_text(*m, "from"), child_text(*m, "to")) {
                    t.map.insert(nfd(&to), nfd(&from));
                }
            }
            for m in &all {
                if let (Some((from, fnode)), Some((to, _))) = (child_text(*m, "from"), child_text(*m, "to")) {
                    if fnode.attribute("preferred").is_some() {
                        t.map.insert(nfd(&to), nfd(&from));
                    }
                }
            }
            for m in &all {
                if let (Some((_, fnode)), Some((to, _))) = (child_text(*m, "from"), child_text(*m, "to")) {
                    if fnode.attribute("raw").is_some() {
                        es.raw.insert(nfd(&to), true);
                    }
                }
            }
        }
        if let Some(mut t) = tm {
            for e in &excludes {
                t.map.remove(e);
            }
            t.finish(false);
            es.types.insert(ty, t);
        }
    }
    es
}

fn decode_set(set: &str) -> &'static DecodeSet {
    static CACHE: OnceLock<Mutex<HashMap<String, &'static DecodeSet>>> = OnceLock::new();
    let m = CACHE.get_or_init(|| Mutex::new(HashMap::default()));
    let mut g = m.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(s) = g.get(set) {
        return s;
    }
    let s: &'static DecodeSet = Box::leak(Box::new(build_decode(set)));
    g.insert(set.to_string(), s);
    s
}

fn encode_set(set: &str) -> &'static EncodeSet {
    static CACHE: OnceLock<Mutex<HashMap<String, &'static EncodeSet>>> = OnceLock::new();
    let m = CACHE.get_or_init(|| Mutex::new(HashMap::default()));
    let mut g = m.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(s) = g.get(set) {
        return s;
    }
    let s: &'static EncodeSet = Box::leak(Box::new(build_encode(set)));
    g.insert(set.to_string(), s);
    s
}

fn ch_at(s: &str, i: usize) -> Option<char> {
    s[i..].chars().next()
}

fn ch_before(s: &str, i: usize) -> Option<char> {
    s[..i].chars().next_back()
}

/// Length of `\pL\pM*` at i, or None.
fn letter_marks(s: &str, i: usize) -> Option<usize> {
    let c = ch_at(s, i)?;
    if !is_letter(c) {
        return None;
    }
    let mut j = i + c.len_utf8();
    while let Some(m) = ch_at(s, j) {
        if is_mark(m) {
            j += m.len_utf8();
        } else {
            break;
        }
    }
    Some(j)
}

fn skip_ws(s: &str, mut i: usize) -> usize {
    while let Some(c) = ch_at(s, i) {
        if is_space(c) {
            i += c.len_utf8();
        } else {
            break;
        }
    }
    i
}

/// Generic global substitution driver: at each position `f` either returns
/// (end, replacement) or None.
fn subst(s: &str, mut f: impl FnMut(&str, usize) -> Option<(usize, String)>) -> String {
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    let mut last = 0;
    while i <= s.len() {
        if let Some((end, rep)) = f(s, i) {
            out.push_str(&s[last..i]);
            out.push_str(&rep);
            // an empty match advances by one char, as Perl does
            if end == i {
                if let Some(c) = ch_at(s, i) {
                    out.push(c);
                    i += c.len_utf8();
                } else {
                    i += 1;
                }
            } else {
                i = end;
            }
            last = i.min(s.len());
            continue;
        }
        match ch_at(s, i) {
            Some(c) => i += c.len_utf8(),
            None => break,
        }
    }
    if last < s.len() {
        out.push_str(&s[last..]);
    }
    out
}

fn tex_char(orig: &str, digits: &str, base: u32) -> String {
    let d = {
        let t = digits.trim_start_matches('0');
        if t.is_empty() && !digits.is_empty() { "0" } else { t }
    };
    if d.chars().count() > 7 {
        return orig.to_string();
    }
    let Ok(n) = u32::from_str_radix(d, base) else { return orig.to_string() };
    if n > 0x10FFFF || n < 0x20 || n == 0x7F || (0xD800..=0xDFFF).contains(&n) {
        return orig.to_string();
    }
    match char::from_u32(n) {
        Some(c) if c != '{' && c != '}' && c != '\\' => c.to_string(),
        _ => orig.to_string(),
    }
}

/// `latex_decode($text)` with the decoding set `set` ('null', 'base' or
/// 'full'): LaTeX character macros to Unicode, result in NFD.
pub fn latex_decode(text: &str, set: &str) -> String {
    if !text.contains('\\') {
        return nfd(&text.replace("\u{131}\u{301}", "\u{ed}"));
    }
    // \hbox {x} -> \hbox{x}
    let mut t = subst(text, |s, i| {
        let r = s[i..].strip_prefix('\\')?;
        let (name, rest) = if let Some(r) = r.strip_prefix("hbox") { ("hbox", r) } else if let Some(r) = r.strip_prefix("box") { ("box", r) } else { return None };
        let after = s.len() - rest.len();
        let j = skip_ws(s, after);
        if j == after || ch_at(s, j) != Some('{') {
            return None;
        }
        let g = grapheme_at(s, j + 1);
        if g == 0 || ch_at(s, j + 1 + g) != Some('}') {
            return None;
        }
        Some((j + 2 + g, format!("\\{}{{{}}}", name, &s[j + 1..j + 1 + g])))
    });
    if set == "null" {
        return t;
    }
    // \char"7B, \char'173, \char123
    if t.contains("\\char") {
        t = subst(&t, |s, i| {
            let r = s[i..].strip_prefix("\\char")?;
            let b = i + 5;
            let (base, start) = match r.chars().next()? {
                '"' => (16, b + 1),
                '\'' => (8, b + 1),
                c if c.is_ascii_digit() => (10, b),
                _ => return None,
            };
            let mut j = start;
            while let Some(c) = ch_at(s, j) {
                let ok = match base {
                    16 => c.is_ascii_hexdigit(),
                    8 => ('0'..='7').contains(&c),
                    _ => c.is_ascii_digit(),
                };
                if ok {
                    j += 1;
                } else {
                    break;
                }
            }
            if j == start {
                return None;
            }
            Some((j, tex_char(&s[i..j], &s[start..j], base)))
        });
    }
    // \foo\ bar -> \foo{} bar
    t = subst(&t, |s, i| {
        if ch_at(s, i) != Some('\\') {
            return None;
        }
        let mut j = i + 1;
        while ch_at(s, j).is_some_and(|c| c.is_ascii_alphabetic()) {
            j += 1;
        }
        if j == i + 1 || ch_at(s, j) != Some('\\') {
            return None;
        }
        let k = skip_ws(s, j + 1);
        if k == j + 1 {
            return None;
        }
        Some((k, format!("{}{{}}{}", &s[i..j], &s[j + 1..k])))
    });
    // ([^{]\\\w)([;,.:%]) -> $1{}$2
    t = subst(&t, |s, i| {
        let c0 = ch_at(s, i)?;
        if c0 == '{' {
            return None;
        }
        let j = i + c0.len_utf8();
        if ch_at(s, j) != Some('\\') {
            return None;
        }
        let w = ch_at(s, j + 1)?;
        if !is_word(w) {
            return None;
        }
        let k = j + 1 + w.len_utf8();
        let p = ch_at(s, k)?;
        if !";,.:%".contains(p) {
            return None;
        }
        Some((k + 1, format!("{}{{}}{}", &s[i..k], p)))
    });
    let ds = decode_set(set);
    for ty in ["greek", "dings", "punctuation", "symbols", "negatedsymbols", "superscripts", "cmdsuperscripts", "letters", "diacritics"] {
        let Some(tm) = ds.types.get(ty) else { continue };
        if tm.keys.is_empty() {
            continue;
        }
        t = match ty {
            "negatedsymbols" => subst(&t, |s, i| {
                let r = s[i..].strip_prefix("\\not\\")?;
                let b = s.len() - r.len();
                let k = tm.candidates(s, b).next()?;
                Some((b + k.len(), tm.map[k].clone()))
            }),
            "superscripts" => subst(&t, |s, i| {
                let r = s[i..].strip_prefix("\\textsuperscript{")?;
                let b = s.len() - r.len();
                for k in tm.candidates(s, b) {
                    if ch_at(s, b + k.len()) == Some('}') {
                        return Some((b + k.len() + 1, tm.map[k].clone()));
                    }
                }
                None
            }),
            "cmdsuperscripts" => subst(&t, |s, i| {
                let r = s[i..].strip_prefix("\\textsuperscript{\\")?;
                let b = s.len() - r.len();
                for k in tm.candidates(s, b) {
                    if ch_at(s, b + k.len()) == Some('}') {
                        return Some((b + k.len() + 1, tm.map[k].clone()));
                    }
                }
                None
            }),
            "dings" => subst(&t, |s, i| {
                let r = s[i..].strip_prefix("\\ding{")?;
                let b = s.len() - r.len();
                let mut j = b;
                while ch_at(s, j).is_some_and(|c| c.is_ascii_digit()) {
                    j += 1;
                }
                if j == b || ch_at(s, j) != Some('}') {
                    return None;
                }
                let n: u64 = s[b..j].parse().ok()?;
                let key = format!("{:X}", n);
                Some((j + 1, tm.map.get(&key).cloned().unwrap_or_else(|| format!("\\ding{{{}}}", &s[b..j]))))
            }),
            "letters" => subst(&t, |s, i| {
                if ch_at(s, i) != Some('\\') {
                    return None;
                }
                for k in tm.candidates(s, i + 1) {
                    let e = i + 1 + k.len();
                    if s[e..].starts_with("{}") {
                        return Some((e + 2, tm.map[k].clone()));
                    }
                    let w = skip_ws(s, e);
                    if w > e {
                        return Some((w, tm.map[k].clone()));
                    }
                    // \b
                    let before = ch_before(s, e).is_some_and(is_word);
                    let after = ch_at(s, e).is_some_and(is_word);
                    if before != after {
                        return Some((e, tm.map[k].clone()));
                    }
                }
                None
            }),
            "punctuation" | "symbols" | "greek" => subst(&t, |s, i| {
                if ch_at(s, i) != Some('\\') {
                    return None;
                }
                for k in tm.candidates(s, i + 1) {
                    let e = i + 1 + k.len();
                    if s[e..].starts_with("{}") {
                        return Some((e + 2, tm.map[k].clone()));
                    }
                    let w = skip_ws(s, e);
                    if w > e {
                        return Some((w, tm.map[k].clone()));
                    }
                    if !ch_before(s, e).is_some_and(|c| c.is_ascii_alphabetic()) || !ch_at(s, e).is_some_and(|c| c.is_ascii_alphabetic()) {
                        return Some((e, tm.map[k].clone()));
                    }
                }
                None
            }),
            "diacritics" => decode_diacritics(&t, tm),
            _ => t,
        };
    }
    // remove braces (or brace markers) around single graphemes unless they are
    // macro arguments
    t = subst(&t, |s, i| {
        let c = ch_at(s, i)?;
        if c != '{' && c != '\u{1f}' {
            return None;
        }
        let g = grapheme_at(s, i + 1);
        if g == 0 {
            return None;
        }
        let close = ch_at(s, i + 1 + g)?;
        if close != '}' && close != '\u{1e}' {
            return None;
        }
        if preceded_by_macro_args(&s[..i]) {
            return None;
        }
        Some((i + 2 + g, s[i + 1..i + 1 + g].to_string()))
    });
    let t = t.replace('\u{1f}', "{").replace('\u{1e}', "}").replace('\u{f}', "{").replace('\u{e}', "}");
    let t = t.replace("\u{131}\u{301}", "\u{ed}");
    nfd(&t)
}

/// Does `prefix` end with `\\\pL+(?:\{[^{]+\})*` ?
fn preceded_by_macro_args(prefix: &str) -> bool {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    if !prefix.contains('\\') {
        return false;
    }
    let re = RE.get_or_init(|| regex::Regex::new(r"\\\pL+(?:\{[^{]+\})*\z").expect("regex"));
    re.is_match(prefix)
}

fn decode_diacritics(text: &str, tm: &TypeMap) -> String {
    // 1. protect {X} not preceded by \<diacritic>\s*
    let mut t = subst(text, |s, i| {
        if ch_at(s, i) != Some('{') {
            return None;
        }
        let g = grapheme_at(s, i + 1);
        if g == 0 || ch_at(s, i + 1 + g) != Some('}') {
            return None;
        }
        let pre = s[..i].trim_end_matches(is_space);
        if tm.keys.iter().any(|k| pre.ends_with(k.as_str()) && pre[..pre.len() - k.len()].ends_with('\\')) {
            return None;
        }
        Some((i + 2 + g, format!("\u{f}{}\u{e}", &s[i + 1..i + 1 + g])))
    });
    // 2. tie accent \t{oo}
    if t.contains("\\t") {
        t = subst(&t, |s, i| {
            let r = s[i..].strip_prefix("\\t")?;
            let b = s.len() - r.len();
            let j = skip_ws(s, b);
            if ch_at(s, j) != Some('{') {
                return None;
            }
            let a = letter_marks(s, j + 1)?;
            let c = letter_marks(s, a)?;
            if ch_at(s, c) != Some('}') {
                return None;
            }
            Some((c + 1, format!("{}\u{361}{}", &s[j + 1..a], &s[a..c])))
        });
    }
    // 3. (\{?)\\($re)\s*\{(\pL\pM*)\}(\}?)
    let rest = |s: &str, q: usize| -> Option<(usize, String, usize, usize)> {
        if ch_at(s, q) != Some('\\') {
            return None;
        }
        for k in tm.candidates(s, q + 1) {
            let e = skip_ws(s, q + 1 + k.len());
            if ch_at(s, e) != Some('{') {
                continue;
            }
            let Some(l) = letter_marks(s, e + 1) else { continue };
            if ch_at(s, l) != Some('}') {
                continue;
            }
            return Some((l + 1, tm.map[k].clone(), e + 1, l));
        }
        None
    };
    t = subst(&t, |s, i| {
        let (brace, q) = if ch_at(s, i) == Some('{') { (true, i + 1) } else { (false, i) };
        let (end, m, ls, le) = rest(s, q)?;
        let mut out = String::new();
        if brace {
            out.push('\u{1f}');
        }
        out.push_str(&s[ls..le]);
        out.push_str(&m);
        let mut end = end;
        if ch_at(s, end) == Some('}') {
            out.push('\u{1e}');
            end += 1;
        }
        Some((end, out))
    });
    // 4. {L} -> markers
    t = subst(&t, |s, i| {
        if ch_at(s, i) != Some('{') {
            return None;
        }
        let l = letter_marks(s, i + 1)?;
        if ch_at(s, l) != Some('}') {
            return None;
        }
        Some((l + 1, format!("\u{1f}{}\u{1e}", &s[i + 1..l])))
    });
    // 5. \<diacritic>(\s*)(letter...) with the code-block conditions
    t = subst(&t, |s, i| {
        if ch_at(s, i) != Some('\\') {
            return None;
        }
        for k in tm.candidates(s, i + 1) {
            let e = i + 1 + k.len();
            let w = skip_ws(s, e);
            let key_letter = k.chars().last().is_some_and(|c| c.is_ascii_alphabetic());
            let c = ch_at(s, w);
            let ok = match c {
                None => false,
                Some(c) => {
                    if !key_letter || w > e {
                        is_letter(c)
                    } else {
                        !(c.is_ascii_alphabetic() || is_space(c))
                    }
                }
            };
            if !ok {
                continue;
            }
            let c = c.unwrap_or(' ');
            let mut j = w + c.len_utf8();
            while let Some(m) = ch_at(s, j) {
                if is_mark(m) {
                    j += m.len_utf8();
                } else {
                    break;
                }
            }
            return Some((j, format!("{}{}", &s[w..j], tm.map[k])));
        }
        None
    });
    t
}

/// `latex_encode($text)` with the encoding set `set`: Unicode characters to
/// LaTeX macros (used for `--output-safechars`).
pub fn latex_encode(text: &str, set: &str) -> String {
    if set == "null" || text.is_ascii() {
        return text.to_string();
    }
    let es = encode_set(set);
    let mut t = text.to_string();
    for ty in ["greek", "dings", "negatedsymbols", "superscripts", "cmdsuperscripts", "diacritics", "letters", "punctuation", "symbols"] {
        let Some(tm) = es.types.get(ty) else { continue };
        if tm.keys.is_empty() {
            continue;
        }
        let first = |s: &str, i: usize| tm.candidates(s, i).next().map(|k| k.to_string());
        t = match ty {
            "negatedsymbols" => subst(&t, |s, i| first(s, i).map(|k| (i + k.len(), format!("{{$\\not\\{}$}}", tm.map[&k])))),
            "superscripts" => subst(&t, |s, i| first(s, i).map(|k| (i + k.len(), format!("\\textsuperscript{{{}}}", tm.map[&k])))),
            "cmdsuperscripts" => subst(&t, |s, i| first(s, i).map(|k| (i + k.len(), format!("\\textsuperscript{{\\{}}}", tm.map[&k])))),
            "dings" => subst(&t, |s, i| first(s, i).map(|k| (i + k.len(), format!("\\ding{{{}}}", u64::from_str_radix(&tm.map[&k], 16).unwrap_or(0))))),
            "letters" => subst(&t, |s, i| {
                first(s, i).map(|k| {
                    let raw = es.raw.contains_key(&k);
                    (i + k.len(), format!("{}{}{}", if raw { "" } else { "\\" }, tm.map[&k], if raw { "" } else { "{}" }))
                })
            }),
            "punctuation" | "symbols" | "greek" => subst(&t, |s, i| {
                first(s, i).map(|k| {
                    let m = &tm.map[&k];
                    let r = if m.starts_with("text") || m.starts_with("guil") {
                        format!("\\{}{{}}", m)
                    } else if es.raw.contains_key(&k) {
                        m.clone()
                    } else {
                        format!("{{$\\{}$}}", m)
                    };
                    (i + k.len(), r)
                })
            }),
            "diacritics" => encode_diacritics(&t, tm),
            _ => t,
        };
    }
    t
}

fn encode_diacritics(text: &str, tm: &TypeMap) -> String {
    let first = |s: &str, i: usize| tm.candidates(s, i).next().map(|k| k.to_string());
    // i($re) -> \x{\i}
    let mut t = subst(text, |s, i| {
        if ch_at(s, i) != Some('i') {
            return None;
        }
        let k = first(s, i + 1)?;
        Some((i + 1 + k.len(), format!("\\{}{{\\i}}", tm.map[&k])))
    });
    // \{(\pL\pM*)\}($re)
    t = subst(&t, |s, i| {
        if ch_at(s, i) != Some('{') {
            return None;
        }
        let l = letter_marks(s, i + 1)?;
        if ch_at(s, l) != Some('}') {
            return None;
        }
        let k = first(s, l + 1)?;
        Some((l + 1 + k.len(), format!("\\{}{{{}}}", tm.map[&k], &s[i + 1..l])))
    });
    // (\pL\pM*)($re): the \pM* is greedy and gives back marks for $re
    t = subst(&t, |s, i| {
        let c = ch_at(s, i)?;
        if !is_letter(c) {
            return None;
        }
        let mut ends = vec![i + c.len_utf8()];
        let mut j = i + c.len_utf8();
        while let Some(m) = ch_at(s, j) {
            if is_mark(m) {
                j += m.len_utf8();
                ends.push(j);
            } else {
                break;
            }
        }
        for &e in ends.iter().rev() {
            if let Some(k) = first(s, e) {
                return Some((e + k.len(), format!("\\{}{{{}}}", tm.map[&k], &s[i..e])));
            }
        }
        None
    });
    for n in [3usize, 2, 1] {
        t = subst(&t, |s, i| {
            let c = ch_at(s, i)?;
            if is_mark(c) {
                return None;
            }
            let mut j = i + c.len_utf8();
            let mut ks = Vec::new();
            for _ in 0..n {
                let k = first(s, j)?;
                j += k.len();
                ks.push(k);
            }
            let mut r = c.to_string();
            for k in &ks {
                r = format!("\\{}{{{}}}", tm.map[k], r);
            }
            Some((j, r))
        });
    }
    t
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_basic() {
        assert_eq!(latex_decode("Aks{\\i}n, {\\\"O}zge", "base"), nfd("Aks{ı}n, Özge"));
        assert_eq!(latex_decode("T{\\\"u}rkmen", "base"), nfd("Türkmen"));
        assert_eq!(latex_decode("\\'e", "base"), nfd("é"));
        assert_eq!(latex_decode("The {\\TeX book}", "base"), "The {\\TeX book}");
        assert_eq!(latex_decode("Part {I}", "base"), "Part {I}");
        assert_eq!(latex_decode("\\c{c}", "base"), nfd("ç"));
        assert_eq!(latex_decode("Computers \\& Typesetting", "base"), "Computers \\& Typesetting");
    }
}
