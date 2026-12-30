//! A port of Unicode::Collate 1.31 (UCA 43, DUCET 13.0.0) and
//! Unicode::Collate::Locale, as biber uses them.
//!
//! The tables come from `data/ducet.bin` and `data/collate-locales.txt`,
//! made by `scripts/gen-collate-data.py` from the Perl module's own files.
//! Gaps: `overrideCJK` (ja, ko, zh tailorings order CJK ideographs by a
//! table in Perl code) is not ported, `preprocess`, `rearrange`, `identical`,
//! `hangul_terminator` and `ignore_level2` are not supported.

use crate::fxhash::{HashMap, HashSet};
use std::sync::OnceLock;

mod cjk;
use cjk::CjkTable;

/// One collation element: the variable flag and four weights.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ce {
    pub var: bool,
    pub w: [u16; 4],
}

/// The parsed DUCET, shared by every collator.
struct Ducet {
    single: HashMap<u32, Vec<Ce>>,
    multi: HashMap<Vec<u32>, Vec<Ce>>,
    maxlength: HashMap<u32, usize>,
    contraction: HashSet<Vec<u32>>,
}

static DUCET_BIN: &[u8] = include_bytes!("../../data/ducet.bin");
static LOCALES_TXT: &str = include_str!("../../data/collate-locales.txt");

fn ducet() -> &'static Ducet {
    static D: OnceLock<Ducet> = OnceLock::new();
    D.get_or_init(|| {
        let b = DUCET_BIN;
        let rd32 = |p: usize| u32::from_le_bytes([b[p], b[p + 1], b[p + 2], b[p + 3]]);
        let rd16 = |p: usize| u16::from_le_bytes([b[p], b[p + 1]]);
        let n = rd32(0) as usize;
        let mut p = 4;
        let mut d = Ducet { single: HashMap::with_capacity_and_hasher(n, Default::default()), multi: HashMap::default(), maxlength: HashMap::default(), contraction: HashSet::default() };
        for _ in 0..n {
            let ncp = b[p] as usize;
            p += 1;
            let cps: Vec<u32> = (0..ncp).map(|i| rd32(p + 4 * i)).collect();
            p += 4 * ncp;
            let nce = b[p] as usize;
            p += 1;
            let mut ces = Vec::with_capacity(nce);
            let mut l3_ignorable = true;
            for _ in 0..nce {
                let ce = Ce { var: b[p] != 0, w: [rd16(p + 1), rd16(p + 3), rd16(p + 5), rd16(p + 7)] };
                if ce.w[0] != 0 || ce.w[1] != 0 || ce.w[2] != 0 {
                    l3_ignorable = false;
                }
                ces.push(ce);
                p += 9;
            }
            if l3_ignorable {
                ces.clear();
            }
            insert_entry(&mut d.single, &mut d.multi, &mut d.maxlength, &mut d.contraction, cps, ces);
        }
        d
    })
}

fn insert_entry(single: &mut HashMap<u32, Vec<Ce>>, multi: &mut HashMap<Vec<u32>, Vec<Ce>>, maxlength: &mut HashMap<u32, usize>, contraction: &mut HashSet<Vec<u32>>, cps: Vec<u32>, ces: Vec<Ce>) {
    if cps.len() == 1 {
        single.insert(cps[0], ces);
        return;
    }
    let m = maxlength.entry(cps[0]).or_insert(0);
    if *m < cps.len() {
        *m = cps.len();
    }
    let mut c = cps.clone();
    while c.len() > 2 {
        c.pop();
        contraction.insert(c.clone());
    }
    multi.insert(cps, ces);
}

/// The variable weighting option.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Variable {
    Blanked,
    NonIgnorable,
    Shifted,
    ShiftTrimmed,
}

impl Variable {
    /// Parse a Unicode::Collate variable name (case-insensitive).
    pub fn parse(s: &str) -> Option<Variable> {
        Some(match s.to_ascii_lowercase().as_str() {
            "blanked" => Variable::Blanked,
            "non-ignorable" => Variable::NonIgnorable,
            "shifted" => Variable::Shifted,
            "shift-trimmed" => Variable::ShiftTrimmed,
            _ => return None,
        })
    }
}

/// The `normalization` option: NFD, `prenormalized` (no normalization,
/// but contractions still look through combining marks), or undef.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Normalization {
    Nfd,
    Prenormalized,
    None,
}

/// A collator: DUCET plus a locale tailoring and options.
#[derive(Clone)]
pub struct Collator {
    tail_single: HashMap<u32, Vec<Ce>>,
    tail_multi: HashMap<Vec<u32>, Vec<Ce>>,
    tail_maxlength: HashMap<u32, usize>,
    tail_contraction: HashSet<Vec<u32>>,
    suppress: HashSet<u32>,
    accepted_locale: String,
    /// Comparison level, 1 to 4.
    pub level: u8,
    pub variable: Variable,
    /// The `normalization` option.
    pub normalization: Normalization,
    pub backwards_flag: u32,
    pub upper_before_lower: bool,
    pub katakana_before_hiragana: bool,
    /// The locale's `overrideCJK` table, if any.
    override_cjk: Option<CjkTable>,
}

/// Unicode::Collate::Locale's `_locale`: the tailoring a locale name selects.
pub fn accepted_locale(locale: &str) -> String {
    if locale.is_empty() {
        return "default".into();
    }
    let known = |l: &str| -> bool { locale_file(l).is_some() };
    let mut l = locale.to_lowercase().replace(['-', ' ', '.'], "_");
    let aliases = [("phone", "phonebook"), ("phonebk", "phonebook"), ("dict", "dictionary"), ("reform", "reformed"), ("trad", "traditional"), ("big5", "big5han"), ("gb2312", "gb2312han")];
    if let Some(p) = l.rfind('_') {
        let tail = l[p + 1..].to_string();
        if !tail.is_empty() && tail.chars().all(|c| c.is_ascii_alphanumeric()) {
            if let Some((_, a)) = aliases.iter().find(|(k, _)| *k == tail) {
                l = format!("{}_{}", &l[..p], a);
            }
        }
    }
    if known(&l) {
        return l;
    }
    let mut code: Vec<&str> = l.split('_').collect();
    let lan = code.remove(0).to_string();
    let scr = if !code.is_empty() && code[0].len() == 4 {
        let s = code.remove(0);
        let mut c = s.chars();
        c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
    } else {
        String::new()
    };
    let reg = if !code.is_empty() && code[0].len() < 4 { code.remove(0).to_uppercase() } else { String::new() };
    let var = if !code.is_empty() { code.remove(0).to_string() } else { String::new() };
    let mut list = Vec::new();
    if !var.is_empty() {
        list.push(format!("{}_{}_{}_{}", lan, scr, reg, var));
        list.push(format!("{}_{}__{}", lan, scr, var));
        list.push(format!("{}_{}_{}", lan, reg, var));
        list.push(format!("{}__{}", lan, var));
    }
    list.push(format!("{}_{}_{}", lan, scr, reg));
    list.push(format!("{}_{}", lan, scr));
    list.push(format!("{}_{}", lan, reg));
    list.push(lan.clone());
    for loc in list {
        if known(&loc) {
            return loc;
        }
    }
    "default".into()
}

/// The `.pl` file name for an accepted locale, or None.
fn locale_file(l: &str) -> Option<&'static str> {
    const PLAIN: &[&str] = &[
        "af", "ar", "as", "az", "be", "bn", "ca", "cs", "cu", "cy", "da", "dsb", "ee", "eo", "es", "et", "fa", "fi", "fil", "fo", "gu", "ha", "haw", "he", "hi", "hr", "hu", "hy", "ig", "is", "ja", "kk", "kl", "kn", "ko",
        "kok", "lkt", "ln", "lt", "lv", "mk", "ml", "mr", "mt", "nb", "nn", "nso", "om", "or", "pa", "pl", "ro", "sa", "se", "si", "sk", "sl", "sq", "sr", "sv", "ta", "te", "th", "tn", "to", "tr", "uk", "ur", "vi", "vo",
        "wae", "wo", "yo", "zh",
    ];
    const MAPPED: &[(&str, &str)] = &[
        ("bs", "hr"),
        ("bs_Cyrl", "sr"),
        ("sr_Latn", "hr"),
        ("de__phonebook", "de_phone"),
        ("de_AT_phonebook", "de_at_ph"),
        ("es__traditional", "es_trad"),
        ("fr_CA", "fr_ca"),
        ("fi__phonebook", "fi_phone"),
        ("si__dictionary", "si_dict"),
        ("sv__reformed", "sv_refo"),
        ("ug_Cyrl", "ug_cyrl"),
        ("zh__big5han", "zh_big5"),
        ("zh__gb2312han", "zh_gb"),
        ("zh__pinyin", "zh_pin"),
        ("zh__stroke", "zh_strk"),
        ("zh__zhuyin", "zh_zhu"),
    ];
    if let Some(p) = PLAIN.iter().find(|p| **p == l) {
        return Some(p);
    }
    MAPPED.iter().find(|(k, _)| *k == l).map(|(_, v)| *v)
}

/// A locale's tailoring: options and entry lines.
struct LocaleDef {
    backwards: Option<u8>,
    upper_before_lower: bool,
    suppress: Vec<u32>,
    override_cjk: Option<CjkTable>,
    entry: Vec<&'static str>,
}

fn locale_def(file: &str) -> Option<LocaleDef> {
    let head = format!("@locale {}\n", file);
    let start = LOCALES_TXT.find(&head)? + head.len();
    let end = LOCALES_TXT[start..].find("@end\n").map(|e| start + e).unwrap_or(LOCALES_TXT.len());
    let mut d = LocaleDef { backwards: None, upper_before_lower: false, suppress: Vec::new(), override_cjk: None, entry: Vec::new() };
    for line in LOCALES_TXT[start..end].lines() {
        if let Some(rest) = line.strip_prefix('@') {
            let (k, v) = rest.split_once(' ').unwrap_or((rest, ""));
            match k {
                "backwards" => d.backwards = v.parse().ok(),
                "upper_before_lower" => d.upper_before_lower = v == "1",
                "overrideCJK" => d.override_cjk = CjkTable::from_module(v),
                "suppress" => d.suppress = v.split_whitespace().filter_map(|h| u32::from_str_radix(h, 16).ok()).collect(),
                _ => {}
            }
        } else {
            d.entry.push(line);
        }
    }
    Some(d)
}

/// `_isUIdeo($u, UCA 43)`: a CJK unified ideograph (the code points
/// `_derivCE` gives a base of FB40 or FB80).
fn is_uideo(code: u32) -> bool {
    const COMPAT: [u8; 28] = [1, 1, 0, 1, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 1, 1];
    let in_r = |a: u32, b: u32| a <= code && code <= b;
    if in_r(0xFA0E, 0xFA29) {
        return COMPAT[(code - 0xFA0E) as usize] == 1;
    }
    in_r(0x4E00, 0x9FFC) || in_r(0x3400, 0x4DBF) || in_r(0x20000, 0x2A6DD) || in_r(0x2A700, 0x2B734) || in_r(0x2B740, 0x2B81D) || in_r(0x2B820, 0x2CEA1) || in_r(0x2CEB0, 0x2EBE0) || in_r(0x30000, 0x3134A)
}

fn hex_array(s: &str) -> Vec<u32> {
    let mut out = Vec::new();
    let mut cur: Option<u32> = None;
    for c in s.chars() {
        if let Some(d) = c.to_digit(16) {
            cur = Some(cur.unwrap_or(0).saturating_mul(16).saturating_add(d));
        } else if let Some(v) = cur.take() {
            out.push(v);
        }
    }
    if let Some(v) = cur {
        out.push(v);
    }
    out
}

fn canonical_class(c: u32) -> u8 {
    char::from_u32(c).map(unicode_normalization::char::canonical_combining_class).unwrap_or(0)
}

impl Collator {
    /// `Unicode::Collate::Locale->new(locale => $locale, entry => $entry)`
    /// with the default options (level 4, variable shifted, NFD).
    pub fn new(locale: &str, extra_entry: Option<&str>) -> Collator {
        let accepted = accepted_locale(locale);
        let mut c = Collator {
            tail_single: HashMap::default(),
            tail_multi: HashMap::default(),
            tail_maxlength: HashMap::default(),
            tail_contraction: HashSet::default(),
            suppress: HashSet::default(),
            accepted_locale: accepted.clone(),
            level: 4,
            variable: Variable::Shifted,
            normalization: Normalization::Nfd,
            backwards_flag: 0,
            upper_before_lower: false,
            katakana_before_hiragana: false,
            override_cjk: None,
        };
        let mut entries: Vec<String> = Vec::new();
        if let Some(def) = locale_file(&accepted).and_then(locale_def) {
            if let Some(b) = def.backwards {
                c.backwards_flag = 1 << b;
            }
            c.upper_before_lower = def.upper_before_lower;
            c.override_cjk = def.override_cjk;
            c.suppress = def.suppress.into_iter().collect();
            entries.extend(def.entry.into_iter().map(str::to_string));
        }
        if let Some(e) = extra_entry {
            entries.extend(e.lines().map(str::to_string));
        }
        for line in entries {
            c.parse_entry(&line);
        }
        c
    }

    /// The accepted locale (`getlocale`): "default" when untailored.
    pub fn getlocale(&self) -> &str {
        &self.accepted_locale
    }

    /// `version`: the DUCET version.
    pub fn version(&self) -> &'static str {
        "13.0.0"
    }

    fn parse_entry(&mut self, line: &str) {
        let t = line.trim_start();
        if !t.starts_with(|c: char| c.is_ascii_hexdigit()) {
            return;
        }
        let line = match line.find(['#', '%']) {
            Some(p) => &line[..p],
            None => line,
        };
        let Some((e, k)) = line.split_once(';') else { return };
        let uv = hex_array(e);
        if uv.is_empty() {
            return;
        }
        let mut ces = Vec::new();
        let mut l3 = true;
        let mut rest = k;
        while let Some(s) = rest.find('[') {
            let Some(e2) = rest[s..].find(']') else { break };
            let arr = &rest[s + 1..s + e2];
            let var = arr.contains('*');
            let wt = hex_array(arr);
            let mut w = [0u16; 4];
            for (i, v) in wt.iter().take(4).enumerate() {
                w[i] = *v as u16;
            }
            if w[0] != 0 || w[1] != 0 || w[2] != 0 {
                l3 = false;
            }
            ces.push(Ce { var, w });
            rest = &rest[s + e2 + 1..];
        }
        if l3 {
            ces.clear();
        }
        insert_entry(&mut self.tail_single, &mut self.tail_multi, &mut self.tail_maxlength, &mut self.tail_contraction, uv, ces);
    }

    fn lookup(&self, cps: &[u32]) -> Option<&Vec<Ce>> {
        let d = ducet();
        if cps.len() == 1 {
            if let Some(v) = self.tail_single.get(&cps[0]) {
                return Some(v);
            }
            return d.single.get(&cps[0]);
        }
        if let Some(v) = self.tail_multi.get(cps) {
            return Some(v);
        }
        if self.suppress.contains(&cps[0]) {
            return None;
        }
        d.multi.get(cps)
    }

    fn maxlength(&self, c: u32) -> Option<usize> {
        let d = ducet();
        let a = self.tail_maxlength.get(&c).copied();
        let b = if self.suppress.contains(&c) { None } else { d.maxlength.get(&c).copied() };
        match (a, b) {
            (Some(x), Some(y)) => Some(x.max(y)),
            (x, y) => x.or(y),
        }
    }

    fn split_ent(&self, src: &mut [Option<u32>], discontiguous: bool) -> Vec<Vec<u32>> {
        let mut buf = Vec::new();
        let mut i = 0;
        while i < src.len() {
            let Some(first) = src[i] else {
                i += 1;
                continue;
            };
            let mut jcps = vec![first];
            if let Some(max_len) = self.maxlength(first) {
                let mut temp = vec![first];
                let mut p = i + 1;
                while temp.len() < max_len && p < src.len() {
                    if let Some(c) = src[p] {
                        temp.push(c);
                        if self.lookup(&temp).is_some() {
                            jcps = temp.clone();
                            i = p;
                        }
                    }
                    p += 1;
                }
                // discontiguous contractions through combining marks
                let p_end = if discontiguous { src.len() } else { 0 };
                let mut pre_cc = 0u8;
                let mut out = Vec::new();
                let mut p = i + 1;
                while p < p_end {
                    let Some(c) = src[p] else {
                        p += 1;
                        continue;
                    };
                    let cur_cc = canonical_class(c);
                    if cur_cc == 0 {
                        break;
                    }
                    let mut t = jcps.clone();
                    t.push(c);
                    if pre_cc != cur_cc && self.lookup(&t).is_some() {
                        jcps = t;
                        out.push(p);
                    } else {
                        pre_cc = cur_cc;
                    }
                    p += 1;
                }
                for o in out {
                    src[o] = None;
                }
            }
            let ignorable = self.lookup(&jcps).is_some_and(|v| v.is_empty());
            if !ignorable {
                buf.push(jcps);
            }
            i += 1;
        }
        buf
    }

    fn deriv_ce(code: u32) -> [Ce; 2] {
        let in_r = |a: u32, b: u32| a <= code && code <= b;
        const COMPAT: [u8; 28] = [1, 1, 0, 1, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 1, 1];
        let mut basic = false;
        let mut tangut = false;
        let mut nushu = false;
        let mut khitan = false;
        if in_r(0x4E00, 0xFA29) {
            basic = if in_r(0xFA0E, 0xFA29) { COMPAT[(code - 0xFA0E) as usize] == 1 } else { code <= 0x9FFC };
        } else {
            tangut = in_r(0x17000, 0x187F7) || in_r(0x18800, 0x18AFF) || in_r(0x18D00, 0x18D08);
            nushu = in_r(0x1B170, 0x1B2FB);
            khitan = in_r(0x18B00, 0x18CD5);
        }
        let base: u32 = if tangut {
            0xFB00
        } else if nushu {
            0xFB01
        } else if khitan {
            0xFB02
        } else if basic {
            0xFB40
        } else if in_r(0x3400, 0x4DBF) || in_r(0x20000, 0x2A6DD) || in_r(0x2A700, 0x2B734) || in_r(0x2B740, 0x2B81D) || in_r(0x2B820, 0x2CEA1) || in_r(0x2CEB0, 0x2EBE0) || in_r(0x30000, 0x3134A) {
            0xFB80
        } else {
            0xFBC0
        };
        let aaaa = if tangut || nushu || khitan { base } else { base + (code >> 15) };
        let bbbb = (if tangut {
            code - 0x17000
        } else if nushu {
            code - 0x1B170
        } else if khitan {
            code - 0x18B00
        } else {
            code & 0x7FFF
        }) | 0x8000;
        let l4 = (code & 0xFFFF) as u16;
        [Ce { var: false, w: [aaaa as u16, 0x20, 0x02, l4] }, Ce { var: false, w: [bbbb as u16, 0, 0, l4] }]
    }

    fn var_ce(&self, ce: Ce) -> Ce {
        let mut d = ce;
        if self.variable == Variable::NonIgnorable {
            return d;
        }
        let shifted = matches!(self.variable, Variable::Shifted | Variable::ShiftTrimmed);
        if ce.var {
            d.w[3] = if shifted { d.w[0] } else { d.w[3] };
            d.w[0] = 0;
            d.w[1] = 0;
            d.w[2] = 0;
        } else if shifted {
            let tot = ce.w[0] as u32 + ce.w[1] as u32 + ce.w[2] as u32;
            if self.variable == Variable::Shifted && tot != 0 {
                if ce.w[0] == 1 {
                    d.w[3] = ce.w[0];
                } else if ce.w[1] == 0 && ce.w[2] == 0 {
                    d.w[3] = 0;
                } else {
                    d.w[3] = 0xFFFF;
                }
            } else {
                d.w[3] = 0;
            }
        }
        d
    }

    fn get_wt(&self, jcps: &[u32], out: &mut Vec<Ce>) {
        let mut u = jcps.to_vec();
        if u.len() == 1 && u[0] > 0x10FFFF {
            u[0] = 0xFFFD;
        }
        if let Some(ces) = self.lookup(&u) {
            out.extend(ces.iter().map(|c| self.var_ce(*c)));
            return;
        }
        let code = u[0];
        if (0xAC00..=0xD7A3).contains(&code) {
            let s = code - 0xAC00;
            let mut dec = vec![0x1100 + s / 588, 0x1161 + (s % 588) / 28];
            if s % 28 != 0 {
                dec.push(0x11A7 + s % 28);
            }
            let groups: Vec<Vec<u32>> = if dec.len() == 2 {
                if self.lookup(&dec).is_some() { vec![dec.clone()] } else { dec.iter().map(|c| vec![*c]).collect() }
            } else {
                let mut g: Vec<Vec<u32>> = dec.iter().map(|c| vec![*c]).collect();
                if self.maxlength(dec[0]).is_some() {
                    if self.lookup(&dec).is_some() {
                        g = vec![dec.clone()];
                    } else if self.lookup(&dec[0..2]).is_some() {
                        g = vec![dec[0..2].to_vec(), vec![dec[2]]];
                    }
                }
                if g.len() == 3 && self.maxlength(dec[1]).is_some() && self.lookup(&dec[1..3]).is_some() {
                    g = vec![vec![dec[0]], dec[1..3].to_vec()];
                }
                g
            };
            for gp in groups {
                if let Some(ces) = self.lookup(&gp) {
                    out.extend(ces.iter().map(|c| self.var_ce(*c)));
                } else {
                    out.extend(Self::deriv_ce(gp[0]).iter().map(|c| self.var_ce(*c)));
                }
            }
            return;
        }
        if let Some(t) = self.override_cjk.filter(|_| u.len() == 1 && is_uideo(code)) {
            if let Some(ces) = cjk::override_ce(t, code) {
                out.extend(ces.into_iter().map(|c| self.var_ce(c)));
                return;
            }
        }
        out.extend(Self::deriv_ce(code).iter().map(|c| self.var_ce(*c)));
    }

    /// `getSortKey`: the sort key as 16-bit units (comparing two keys as
    /// unit sequences equals Perl's byte-string `cmp`).
    pub fn sort_key(&self, s: &str) -> Vec<u16> {
        let text: String = if self.normalization == Normalization::Nfd { crate::unicode::nfd(s) } else { s.to_string() };
        let mut src: Vec<Option<u32>> = text.chars().map(|c| Some(c as u32)).collect();
        let ents = self.split_ent(&mut src, self.normalization != Normalization::None);
        let mut ces = Vec::with_capacity(ents.len() + 4);
        for e in &ents {
            self.get_wt(e, &mut ces);
        }
        let mut key = self.mk_sort_key(&mut ces);
        if self.level == 4 {
            key.push(0);
        }
        key
    }

    fn mk_sort_key(&self, buf: &mut [Ce]) -> Vec<u16> {
        if buf.is_empty() {
            return vec![0, 0, 0];
        }
        let level = self.level as usize;
        let v2i = self.variable != Variable::NonIgnorable;
        let mut levels: [Vec<u16>; 4] = Default::default();
        let mut last_is_var = false;
        for v in buf.iter_mut() {
            if v2i {
                if v.var {
                    last_is_var = true;
                } else if v.w[0] != 0 {
                    last_is_var = false;
                } else if last_is_var {
                    continue;
                }
            }
            if v.w[2] < 256 {
                let mut t = v.w[2];
                if self.upper_before_lower {
                    if (0x8..=0xC).contains(&t) {
                        t -= 6;
                    } else if (0x2..=0x6).contains(&t) {
                        t += 6;
                    } else if t == 0x1C {
                        t += 1;
                    } else if t == 0x1D {
                        t -= 1;
                    }
                }
                if self.katakana_before_hiragana {
                    if (0x0F..=0x13).contains(&t) {
                        t -= 2;
                    } else if (0xD..=0xE).contains(&t) {
                        t += 5;
                    }
                }
                v.w[2] = t;
            }
            for (lv, l) in levels.iter_mut().enumerate().take(level) {
                if v.w[lv] != 0 {
                    l.push(v.w[lv]);
                }
            }
        }
        let mut d = Vec::new();
        for (lv, l) in levels.iter().enumerate().take(level) {
            if self.backwards_flag & (1 << (lv + 1)) != 0 {
                d.extend(l.iter().rev());
            } else {
                d.extend(l.iter());
            }
            if lv + 1 < 4 {
                d.push(0);
            }
        }
        for lv in level..4 {
            if lv + 1 < 4 {
                d.push(0);
            }
        }
        d
    }

    /// `viewSortKey`.
    pub fn view_sort_key(&self, s: &str) -> String {
        visualize(&self.sort_key(s))
    }
}

/// `visualizeSortKey` for UCA version >= 9.
pub fn visualize(key: &[u16]) -> String {
    let mut d = String::from("[");
    let mut sep = 0;
    for &u in key {
        if u != 0 || sep >= 4 {
            if !d.ends_with('[') {
                d.push(' ');
            }
            d.push_str(&format!("{:04X}", u));
        } else {
            if !d.ends_with('[') {
                d.push(' ');
            }
            d.push('|');
            sep += 1;
        }
    }
    d.push(']');
    d
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn view_keys_match_perl() {
        let mut c = Collator::new("en_US", None);
        assert_eq!(c.view_sort_key("Ab c"), "[1FA2 1FBC 1FD6 | 0020 0020 0020 | 0008 0002 0002 | FFFF FFFF 0209 FFFF |]");
        c.level = 1;
        assert_eq!(c.view_sort_key("E"), "[2007 | | |]");
    }
}
