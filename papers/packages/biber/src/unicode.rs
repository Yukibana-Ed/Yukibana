//! Unicode helpers shared by the port: Perl-like case mapping, character
//! classes and normalisation.
//!
//! Known gap: Rust's tables follow a newer Unicode version than the Perl that
//! runs biber 2.24, and Perl's grapheme Extend/SpacingMark classes are
//! approximated by the mark categories.

use unicode_general_category::{get_general_category, GeneralCategory};
use unicode_normalization::UnicodeNormalization;

fn map_chars(s: &str, table: &[(u32, &str)], out: &mut String) {
    for ch in s.chars() {
        match table.binary_search_by_key(&(ch as u32), |e| e.0) {
            Ok(i) => out.push_str(table[i].1),
            Err(_) => out.push(ch),
        }
    }
}

/// Perl `lc`: per-character lower case mapping (no final-sigma context:
/// `lc("ΣΑΣ")` is `σασ`), as Perl 5.38 / Unicode 15.0.
pub fn lc(s: &str) -> String {
    if s.is_ascii() {
        return s.to_ascii_lowercase();
    }
    let mut o = String::with_capacity(s.len());
    map_chars(s, &crate::casemap_data::LC, &mut o);
    o
}

/// Perl `uc`.
pub fn uc(s: &str) -> String {
    if s.is_ascii() {
        return s.to_ascii_uppercase();
    }
    let mut o = String::with_capacity(s.len());
    map_chars(s, &crate::casemap_data::UC, &mut o);
    o
}

/// Perl `ucfirst`: the first character in title case (`ǆ` → `ǅ`).
pub fn ucfirst(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        Some(f) => {
            let mut o = String::with_capacity(s.len() + 2);
            map_chars(f.encode_utf8(&mut [0u8; 4]), &crate::casemap_data::TC, &mut o);
            o.push_str(c.as_str());
            o
        }
        None => String::new(),
    }
}

/// Perl `fc` (full case folding: `ß` → `ss`, `ﬁ` → `fi`, `µ` → `μ`).
pub fn fc(s: &str) -> String {
    if s.is_ascii() {
        return s.to_ascii_lowercase();
    }
    let mut o = String::with_capacity(s.len());
    map_chars(s, &crate::casemap_data::FC, &mut o);
    o
}

/// btparse BT_CASE_LOWER mapping.
pub fn bt_lowercase(s: &str) -> String {
    lc(s)
}

/// btparse BT_CASE_FOLD mapping.
pub fn bt_casefold(s: &str) -> String {
    fc(s)
}

/// bt_uni_islower: is the first character General_Category=Ll?
pub fn bt_islower(s: &str) -> bool {
    match s.chars().next() {
        Some(c) if c.is_ascii() => c.is_ascii_lowercase(),
        Some(c) => get_general_category(c) == GeneralCategory::LowercaseLetter,
        None => false,
    }
}

/// Is `c` a grapheme extender (Extend, SpacingMark or ZWJ)?
pub fn is_grapheme_extend(c: char) -> bool {
    if c.is_ascii() {
        return false;
    }
    matches!(get_general_category(c), GeneralCategory::NonspacingMark | GeneralCategory::EnclosingMark | GeneralCategory::SpacingMark)
        || c == '\u{200D}'
        || c == '\u{200C}'
        || ('\u{1F3FB}'..='\u{1F3FF}').contains(&c)
        || ('\u{E0020}'..='\u{E007F}').contains(&c)
}

/// bt_uni_grapheme_len: bytes of the character at the start of `b` plus any
/// following extenders. `b` must start on a character boundary of valid UTF-8.
pub fn bt_grapheme_len(b: &[u8]) -> usize {
    let s = match std::str::from_utf8(b) {
        Ok(s) => s,
        Err(e) => std::str::from_utf8(&b[..e.valid_up_to()]).unwrap_or(""),
    };
    let mut it = s.char_indices();
    let Some((_, first)) = it.next() else { return if b.is_empty() { 0 } else { 1 } };
    let mut len = first.len_utf8();
    for (i, c) in it {
        if is_grapheme_extend(c) {
            len = i + c.len_utf8();
        } else {
            break;
        }
    }
    len
}

/// Unicode NFD.
pub fn nfd(s: &str) -> String {
    if s.is_ascii() {
        s.to_string()
    } else {
        s.nfd().collect()
    }
}

/// Unicode NFC.
pub fn nfc(s: &str) -> String {
    if s.is_ascii() || unicode_normalization::is_nfc_quick(s.chars()) == unicode_normalization::IsNormalized::Yes {
        return s.to_string();
    }
    // Normalise line by line: a newline is a starter that never composes,
    // and most lines of a .bbl are ASCII.
    let mut out = String::with_capacity(s.len());
    for line in s.split_inclusive('\n') {
        if line.is_ascii() {
            out.push_str(line);
        } else {
            out.extend(line.nfc());
        }
    }
    out
}

/// Unicode NFKD.
pub fn nfkd(s: &str) -> String {
    if s.is_ascii() {
        s.to_string()
    } else {
        s.nfkd().collect()
    }
}

/// General category helpers used for Perl's \pL, \pM, \pN, \pP, \pS.
pub fn is_letter(c: char) -> bool {
    if c.is_ascii() {
        return c.is_ascii_alphabetic();
    }
    matches!(
        get_general_category(c),
        GeneralCategory::UppercaseLetter | GeneralCategory::LowercaseLetter | GeneralCategory::TitlecaseLetter | GeneralCategory::ModifierLetter | GeneralCategory::OtherLetter
    )
}

pub fn is_mark(c: char) -> bool {
    !c.is_ascii() && matches!(get_general_category(c), GeneralCategory::NonspacingMark | GeneralCategory::EnclosingMark | GeneralCategory::SpacingMark)
}

pub fn is_punct(c: char) -> bool {
    matches!(
        get_general_category(c),
        GeneralCategory::ConnectorPunctuation
            | GeneralCategory::DashPunctuation
            | GeneralCategory::OpenPunctuation
            | GeneralCategory::ClosePunctuation
            | GeneralCategory::InitialPunctuation
            | GeneralCategory::FinalPunctuation
            | GeneralCategory::OtherPunctuation
    )
}

pub fn is_symbol(c: char) -> bool {
    matches!(get_general_category(c), GeneralCategory::MathSymbol | GeneralCategory::CurrencySymbol | GeneralCategory::ModifierSymbol | GeneralCategory::OtherSymbol)
}

pub fn is_dash_punct(c: char) -> bool {
    get_general_category(c) == GeneralCategory::DashPunctuation
}

/// Perl \w (Unicode word character).
pub fn is_word(c: char) -> bool {
    if c.is_ascii() {
        return c.is_ascii_alphanumeric() || c == '_';
    }
    // \w is Alphabetic, Nd, marks, Pc and the joiners: not No (`¹`, `½`)
    c.is_alphabetic() || is_digit(c) || is_mark(c) || get_general_category(c) == GeneralCategory::ConnectorPunctuation || c == '\u{200c}' || c == '\u{200d}'
}

/// Perl \s (Unicode whitespace).
pub fn is_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\x0b' | '\x0c' | '\r' | ' ' | '\u{85}' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}')
}

/// Perl \d (Unicode decimal digit).
pub fn is_digit(c: char) -> bool {
    if c.is_ascii() {
        return c.is_ascii_digit();
    }
    get_general_category(c) == GeneralCategory::DecimalNumber
}

/// The extended grapheme cluster starting at byte `i` of `s` (Perl \X), as
/// a byte length.
pub fn grapheme_at(s: &str, i: usize) -> usize {
    use unicode_segmentation::UnicodeSegmentation;
    s[i..].graphemes(true).next().map(|g| g.len()).unwrap_or(0)
}

/// Zeros of the Unicode decimal digit (Nd) runs.
const ND_ZEROS: &[u32] = &[
    0x30, 0x660, 0x6f0, 0x7c0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66, 0xde6, 0xe50, 0xed0, 0xf20, 0x1040, 0x1090, 0x17e0, 0x1810, 0x1946, 0x19d0,
    0x1a80, 0x1a90, 0x1b50, 0x1bb0, 0x1c40, 0x1c50, 0xa620, 0xa8d0, 0xa900, 0xa9d0, 0xa9f0, 0xaa50, 0xabf0, 0xff10, 0x104a0, 0x10d30, 0x11066, 0x110f0, 0x11136, 0x111d0,
    0x112f0, 0x11450, 0x114d0, 0x11650, 0x116c0, 0x11730, 0x118e0, 0x11950, 0x11c50, 0x11d50, 0x11da0, 0x11f50, 0x16a60, 0x16ac0, 0x16b50, 0x1d7ce, 0x1d7d8, 0x1d7e2,
    0x1d7ec, 0x1d7f6, 0x1e140, 0x1e2f0, 0x1e4f0, 0x1e950, 0x1fbf0,
];

/// The value of a decimal digit of any script (`None` for other characters).
pub fn digit_value(c: char) -> Option<u32> {
    let u = c as u32;
    ND_ZEROS.iter().find(|z| u >= **z && u < **z + 10).map(|z| u - z)
}

/// The Unicode `Dash` property (`\p{Dash}`): dash punctuation plus the
/// few math and super/subscript dashes outside it.
pub fn is_dash(c: char) -> bool {
    is_dash_punct(c) || matches!(c, '\u{2053}' | '\u{207B}' | '\u{208B}' | '\u{2212}')
}
