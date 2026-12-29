//! Grapheme clusters as `Unicode::GCString` (sombok 2.4.0, Unicode 8.0.0,
//! as bundled with biber 2.24) counts them. biber uses GCString for label
//! widths, `sortinit`, initials and name joining; Perl's own `\X` and
//! `\b{gcb}` follow a newer Unicode and stay with `unicode-segmentation`.
//!
//! Sombok's rules are Unicode 8's extended clusters: no GB9c conjuncts, no
//! emoji ZWJ sequences, and any run of regional indicators is one cluster.
//! The classes come from `data/gcb.txt`, probed from the bundled module by
//! `scripts/gen-gcb-data.pl`.

use std::sync::OnceLock;

static GCB_TXT: &str = include_str!("../data/gcb.txt");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Gcb {
    Other,
    Cr,
    Lf,
    Control,
    Extend,
    Prepend,
    Ri,
    L,
    V,
    T,
    Lv,
    Lvt,
}

fn table() -> &'static [(u32, u32, Gcb)] {
    static T: OnceLock<Vec<(u32, u32, Gcb)>> = OnceLock::new();
    T.get_or_init(|| {
        GCB_TXT
            .lines()
            .map(|l| {
                let f: Vec<&str> = l.split(' ').collect();
                let c = match f[2] {
                    "CR" => Gcb::Cr,
                    "LF" => Gcb::Lf,
                    "Control" => Gcb::Control,
                    "Extend" => Gcb::Extend,
                    "Prepend" => Gcb::Prepend,
                    "RI" => Gcb::Ri,
                    "L" => Gcb::L,
                    "V" => Gcb::V,
                    "T" => Gcb::T,
                    "LV" => Gcb::Lv,
                    "LVT" => Gcb::Lvt,
                    x => panic!("gcb class {x}"),
                };
                (u32::from_str_radix(f[0], 16).unwrap_or(0), u32::from_str_radix(f[1], 16).unwrap_or(0), c)
            })
            .collect()
    })
}

fn class(c: char) -> Gcb {
    let cp = c as u32;
    if cp < 0x7f && cp >= 0x20 {
        return Gcb::Other;
    }
    let t = table();
    match t.binary_search_by(|(a, b, _)| if cp < *a { std::cmp::Ordering::Greater } else if cp > *b { std::cmp::Ordering::Less } else { std::cmp::Ordering::Equal }) {
        Ok(i) => t[i].2,
        Err(_) => Gcb::Other,
    }
}

/// Whether sombok keeps `a` and `b` (adjacent) in one cluster.
fn joins(a: Gcb, b: Gcb) -> bool {
    use Gcb::*;
    match (a, b) {
        (Cr, Lf) => true,
        (Cr | Lf | Control, _) | (_, Cr | Lf | Control) => false,
        (L, L | V | Lv | Lvt) => true,
        (Lv | V, V | T) => true,
        (Lvt | T, T) => true,
        (Ri, Ri) => true,
        (_, Extend) => true,
        (Prepend, _) => true,
        _ => false,
    }
}

/// The clusters of `s`, in order; their concatenation is `s`.
pub fn graphemes(s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut prev: Option<Gcb> = None;
    for (i, c) in s.char_indices() {
        let k = class(c);
        if let Some(p) = prev {
            if !joins(p, k) {
                out.push(&s[start..i]);
                start = i;
            }
        }
        prev = Some(k);
    }
    if start < s.len() {
        out.push(&s[start..]);
    }
    out
}

/// `Unicode::GCString->new($s)->length`.
pub fn gc_len(s: &str) -> usize {
    graphemes(s).len()
}

/// `Unicode::GCString->new($s)->substr($off, $len)->as_string`: a negative
/// offset counts from the end, a negative length leaves that many off the
/// end; out-of-range parts are clipped.
pub fn gc_substr(s: &str, off: i64, len: i64) -> String {
    let g = graphemes(s);
    let n = g.len() as i64;
    let start = if off < 0 { (n + off).max(0) } else { off.min(n) };
    let end = if len < 0 { (n + len).max(start) } else { (start + len).min(n) };
    g[start as usize..end as usize].concat()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sombok_clusters() {
        // From Perl: Unicode::GCString->new(...) with biber's bundled module
        assert_eq!(graphemes("ज्वर"), ["ज्", "व", "र"]);
        assert_eq!(graphemes("क्षे"), ["क्", "षे"]);
        assert_eq!(graphemes("👨\u{200d}👩\u{200d}👧x"), ["👨\u{200d}", "👩\u{200d}", "👧", "x"]);
        assert_eq!(graphemes("🇩🇪🇫🇷"), ["🇩🇪🇫🇷"]);
        assert_eq!(graphemes("e\u{301}x"), ["e\u{301}", "x"]);
        assert_eq!(graphemes("\r\nx"), ["\r\n", "x"]);
        assert_eq!(graphemes("가각"), ["가", "각"]);
    }
}
