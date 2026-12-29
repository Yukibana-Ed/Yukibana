//! Text encodings as Perl's Encode sees them: name lookup (with biber's
//! aliases), strict decoding with Encode's error messages, and encoding
//! with a check or with `FB_PERLQQ` escapes.

use crate::fxhash::HashMap;
use std::sync::OnceLock;

use crate::encodings_data::TABLES;

/// A resolved encoding.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Encoding {
    /// Perl's lax `utf8`.
    Utf8Lax,
    /// Perl's strict `UTF-8` (`utf-8-strict`).
    Utf8,
    Ascii,
    /// An index into the single-byte tables.
    Table(usize),
}

impl Encoding {
    /// Encode's canonical name for messages.
    pub fn name(self) -> &'static str {
        match self {
            Encoding::Utf8Lax => "utf8",
            Encoding::Utf8 => "utf-8-strict",
            Encoding::Ascii => "ascii",
            Encoding::Table(i) => TABLES[i].0,
        }
    }

    /// The prefix Encode uses in decode errors ("utf8", "UTF-8", the name).
    fn err_name(self) -> &'static str {
        match self {
            Encoding::Utf8 => "UTF-8",
            e => e.name(),
        }
    }

    /// True for both UTF-8 variants.
    pub fn is_utf8(self) -> bool {
        matches!(self, Encoding::Utf8 | Encoding::Utf8Lax)
    }
}

/// `find_encoding`: resolve an encoding name, or None if Encode would not
/// know it.
pub fn find(name: &str) -> Option<Encoding> {
    let l = name.trim().to_ascii_lowercase();
    match l.as_str() {
        "utf8" => return Some(Encoding::Utf8Lax),
        "utf-8" | "utf-8-strict" | "lutf8" | "utf8x" => return Some(Encoding::Utf8),
        "ascii" | "us-ascii" | "x-ascii" | "iso-646-us" | "ansi_x3.4-1968" => return Some(Encoding::Ascii),
        _ => {}
    }
    let canon: String = match l.as_str() {
        "ansinew" => "cp1252".into(),
        "applemac" | "next" | "x-mac-roman" | "x-nextstep" | "macroman" | "mac-roman" | "mac" => "macroman".into(),
        "applemacce" | "x-mac-centeuro" | "macce" | "maccentraleurroman" => "maccentraleurroman".into(),
        "x-mac-cyrillic" | "maccyrillic" | "maccyr" => "maccyrillic".into(),
        "koi8r" | "koi8-r" => "koi8-r".into(),
        "koi8u" | "koi8-u" => "koi8-u".into(),
        _ => {
            if let Some(n) = l.strip_prefix("latin") {
                let m = match n.trim_start_matches(['-', '_', ' ']) {
                    "1" => "1",
                    "2" => "2",
                    "3" => "3",
                    "4" => "4",
                    "5" => "9",
                    "6" => "10",
                    "7" => "13",
                    "8" => "14",
                    "9" => "15",
                    "10" => "16",
                    _ => return None,
                };
                format!("iso-8859-{}", m)
            } else if let Some(rest) = l.strip_prefix("iso") {
                let r = rest.trim_start_matches(['-', '_', ' ']);
                let r = r.strip_prefix("8859").map(|x| x.trim_start_matches(['-', '_', ' ']));
                match r {
                    Some(n) if !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()) => format!("iso-8859-{}", n),
                    _ => return None,
                }
            } else if let Some(n) = l.strip_prefix("windows-").or_else(|| l.strip_prefix("cp")).or_else(|| l.strip_prefix("winlatin")) {
                format!("cp{}", n)
            } else if let Some(n) = l.strip_prefix("ibm-").or_else(|| l.strip_prefix("ibm")) {
                format!("cp{}", n)
            } else {
                l.clone()
            }
        }
    };
    TABLES.iter().position(|(n, _)| n.to_ascii_lowercase() == canon).map(Encoding::Table)
}

fn reverse(i: usize) -> &'static HashMap<u32, u8> {
    static R: OnceLock<Vec<HashMap<u32, u8>>> = OnceLock::new();
    &R.get_or_init(|| {
        TABLES
            .iter()
            .map(|(_, t)| {
                let mut m = HashMap::default();
                for (b, c) in t.iter().enumerate() {
                    if *c != 0xFFFF {
                        m.entry(*c as u32).or_insert(b as u8);
                    }
                }
                m
            })
            .collect()
    })[i]
}

/// `decode($enc, $bytes, FB_CROAK)`: the text, or Encode's message
/// without the " at FILE line N." suffix.
pub fn decode(enc: Encoding, bytes: &[u8]) -> Result<String, String> {
    match enc {
        Encoding::Utf8 | Encoding::Utf8Lax => match std::str::from_utf8(bytes) {
            Ok(s) => Ok(s.to_string()),
            Err(e) => {
                let b = bytes[e.valid_up_to()];
                Err(format!("{} \"\\x{:02X}\" does not map to Unicode", enc.err_name(), b))
            }
        },
        Encoding::Ascii => {
            let mut s = String::with_capacity(bytes.len());
            for &b in bytes {
                if b >= 0x80 {
                    return Err(format!("ascii \"\\x{:02X}\" does not map to Unicode", b));
                }
                s.push(b as char);
            }
            Ok(s)
        }
        Encoding::Table(i) => {
            let t = &TABLES[i].1;
            let mut s = String::with_capacity(bytes.len());
            for &b in bytes {
                let c = t[b as usize];
                if c == 0xFFFF {
                    return Err(format!("{} \"\\x{:02X}\" does not map to Unicode", TABLES[i].0, b));
                }
                s.push(char::from_u32(c as u32).unwrap_or('\u{FFFD}'));
            }
            Ok(s)
        }
    }
}

/// Decode `bytes` as PerlIO::utf8_strict does (File::Slurper's layer for
/// UTF-8 before biber 2.24). Returns the text, or the layer's message for
/// the first problem: an ill-formed sequence (its maximal subpart, as
/// `<E2 82>`) or a noncharacter (U+FDD0..U+FDEF, U+xFFFE, U+xFFFF).
pub fn decode_utf8_strict(bytes: &[u8]) -> Result<String, String> {
    let (text, bad) = match std::str::from_utf8(bytes) {
        Ok(s) => (s, None),
        Err(e) => {
            let v = e.valid_up_to();
            let n = e.error_len().unwrap_or(bytes.len() - v);
            (std::str::from_utf8(&bytes[..v]).unwrap_or(""), Some(&bytes[v..v + n]))
        }
    };
    if let Some(c) = text.chars().find(|&c| matches!(c as u32, 0xFDD0..=0xFDEF) || (c as u32) & 0xFFFE == 0xFFFE) {
        return Err(format!("Can't interchange noncharacter code point U+{:04X}", c as u32));
    }
    match bad {
        None => Ok(text.to_string()),
        Some(b) => Err(format!("Can't decode ill-formed UTF-8 octet sequence <{}>", b.iter().map(|x| format!("{:02X}", x)).collect::<Vec<_>>().join(" "))),
    }
}

/// Can every character of `s` be encoded?
pub fn can_encode(enc: Encoding, s: &str) -> bool {
    match enc {
        Encoding::Utf8 | Encoding::Utf8Lax => true,
        Encoding::Ascii => s.is_ascii(),
        Encoding::Table(i) => {
            let r = reverse(i);
            s.chars().all(|c| r.contains_key(&(c as u32)))
        }
    }
}

/// `encode($enc, $s, FB_PERLQQ)`: unencodable characters become `\x{XXXX}`.
pub fn encode_perlqq(enc: Encoding, s: &str) -> Vec<u8> {
    match enc {
        Encoding::Utf8 | Encoding::Utf8Lax => s.as_bytes().to_vec(),
        Encoding::Ascii => {
            let mut v = Vec::with_capacity(s.len());
            for c in s.chars() {
                if c.is_ascii() {
                    v.push(c as u8);
                } else {
                    v.extend(format!("\\x{{{:04x}}}", c as u32).bytes());
                }
            }
            v
        }
        Encoding::Table(i) => {
            let r = reverse(i);
            let mut v = Vec::with_capacity(s.len());
            for c in s.chars() {
                match r.get(&(c as u32)) {
                    Some(b) => v.push(*b),
                    None => v.extend(format!("\\x{{{:04x}}}", c as u32).bytes()),
                }
            }
            v
        }
    }
}
