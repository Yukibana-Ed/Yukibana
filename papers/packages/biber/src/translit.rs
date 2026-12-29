//! Transliteration for sorting: the three Lingua::Translit 0.29 tables
//! biber 2.24 uses (`Biber::Utils::_get_transliterator`), applied the way
//! `Lingua::Translit::translit` applies them. Owner area "sorting".
//!
//! The tables are in `data/translit.tsv` (made by
//! `scripts/gen-translit-data.pl` from the module biber bundles). Each rule
//! replaces a literal string, optionally only where the next character
//! (`before`) or the previous one (`after`) matches a context: `\b` or a
//! character class `[...]`. Those are the only contexts the three tables use.

use std::sync::OnceLock;

use crate::unicode::{is_word, nfc};

static TABLES_TSV: &str = include_str!("../data/translit.tsv");

/// A rule context: Perl `\b` or a class of characters.
#[derive(Debug)]
enum Context {
    Boundary,
    Class(Vec<char>),
}

#[derive(Debug)]
struct Rule {
    from: Vec<char>,
    to: String,
    /// Lookahead after the match (`$c->{before}`).
    before: Option<Context>,
    /// Lookbehind before the match (`$c->{after}`).
    after: Option<Context>,
}

/// One transliteration table.
#[derive(Debug)]
pub struct Table {
    rules: Vec<Rule>,
}

fn context(s: &str) -> Option<Context> {
    match s {
        "" => None,
        "\\b" => Some(Context::Boundary),
        _ => {
            let inner = s.strip_prefix('[').and_then(|r| r.strip_suffix(']')).unwrap_or_else(|| panic!("translit context {s:?} not supported"));
            Some(Context::Class(inner.chars().collect()))
        }
    }
}

fn tables() -> &'static [(&'static str, Table)] {
    static T: OnceLock<Vec<(&'static str, Table)>> = OnceLock::new();
    T.get_or_init(|| {
        let mut out: Vec<(&'static str, Table)> = Vec::new();
        for line in TABLES_TSV.lines() {
            let f: Vec<&'static str> = line.split('\t').collect();
            let rule = Rule { from: f[1].chars().collect(), to: f[2].to_string(), before: context(f[3]), after: context(f[4]) };
            match out.last_mut() {
                Some((n, t)) if *n == f[0] => t.rules.push(rule),
                _ => out.push((f[0], Table { rules: vec![rule] })),
            }
        }
        out
    })
}

/// Whether position `p` of `t` (between `t[p-1]` and `t[p]`) is a Perl `\b`.
fn boundary(t: &[char], p: usize) -> bool {
    let l = p > 0 && is_word(t[p - 1]);
    let r = p < t.len() && is_word(t[p]);
    l != r
}

impl Table {
    /// `Lingua::Translit::translit`: every rule in order, each a global
    /// substitution over the result of the previous one.
    pub fn translit(&self, text: &str) -> String {
        let mut t: Vec<char> = text.chars().collect();
        for r in &self.rules {
            if r.from.is_empty() || t.len() < r.from.len() {
                continue;
            }
            let mut out: Vec<char> = Vec::with_capacity(t.len());
            let mut i = 0;
            let mut changed = false;
            while i < t.len() {
                let end = i + r.from.len();
                let hit = end <= t.len()
                    && t[i..end] == r.from[..]
                    && match &r.after {
                        None => true,
                        Some(Context::Boundary) => boundary(&t, i),
                        Some(Context::Class(c)) => i > 0 && c.contains(&t[i - 1]),
                    }
                    && match &r.before {
                        None => true,
                        Some(Context::Boundary) => boundary(&t, end),
                        Some(Context::Class(c)) => end < t.len() && c.contains(&t[end]),
                    };
                if hit {
                    out.extend(r.to.chars());
                    i = end;
                    changed = true;
                } else {
                    out.push(t[i]);
                    i += 1;
                }
            }
            if changed {
                t = out;
            }
        }
        t.into_iter().collect()
    }
}

/// `_get_transliterator`: the table for a (lower-cased) from/to pair, or
/// None for a pair biber has no table for (it then warns and leaves text
/// as it is).
pub fn transliterator(from: &str, to: &str) -> Option<&'static Table> {
    let id = match (from, to) {
        ("iast", "devanagari") => "iast_devanagari",
        ("russian", "ala-lc") => "ala-lc_rus",
        ("russian", "bgn/pcgn-standard") => "bgn/pcgn_rus_standard",
        _ => return None,
    };
    tables().iter().find(|(n, _)| *n == id).map(|(_, t)| t)
}

/// Whether biber accepts a from/to pair without the "Invalid
/// transliteration from/to pair" warning (both lower-cased).
pub fn valid_pair(from: &str, to: &str) -> bool {
    ["iast", "russian"].contains(&from) && ["devanagari", "ala-lc", "bgn/pcgn-standard"].contains(&to)
}

/// `call_transliterator`: `text` (NFC) through the pair's table, or
/// unchanged when there is none.
pub fn call_transliterator(from: &str, to: &str, text: &str) -> String {
    match transliterator(from, to) {
        Some(t) => t.translit(&nfc(text)),
        None => text.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bgn_contexts() {
        // Values from Perl: Lingua::Translit->new('BGN/PCGN RUS Standard')->translit(...)
        assert_eq!(call_transliterator("russian", "bgn/pcgn-standard", "Булгаков"), "Bulgakov");
        assert_eq!(call_transliterator("russian", "bgn/pcgn-standard", "Ель ёж"), "Yel' yëzh");
        assert_eq!(call_transliterator("russian", "bgn/pcgn-standard", "подъезд Объём"), "pod''yezd Ob''yëm");
        assert_eq!(call_transliterator("iast", "devanagari", "saṃskṛtam bhāṣā"), "संस्कृतम् भाषा");
        assert_eq!(call_transliterator("russian", "ala-lc", "Подъезд Ъ щука"), "Pod″ezd  shchuka");
    }
}
