//! The `overrideCJK` tables of Unicode::Collate::CJK 1.31 (Big5, GB2312,
//! JISX0208, Korean, Pinyin, Stroke, Zhuyin) that the zh*, ja and ko
//! tailorings use. `data/cjk/<Module>.txt` is each module's `__DATA__`
//! (written by `scripts/gen-collate-data.py`), read the way the module's
//! own loader reads it.

use std::sync::OnceLock;

use super::Ce;
use crate::fxhash::HashMap;

/// An `overrideCJK` table.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CjkTable {
    Big5,
    Gb2312,
    Jisx0208,
    Korean,
    Pinyin,
    Stroke,
    Zhuyin,
}

impl CjkTable {
    /// The table a locale file's `@overrideCJK <Module>` line names.
    pub fn from_module(m: &str) -> Option<CjkTable> {
        Some(match m {
            "Big5" => CjkTable::Big5,
            "GB2312" => CjkTable::Gb2312,
            "JISX0208" => CjkTable::Jisx0208,
            "Korean" => CjkTable::Korean,
            "Pinyin" => CjkTable::Pinyin,
            "Stroke" => CjkTable::Stroke,
            "Zhuyin" => CjkTable::Zhuyin,
            _ => return None,
        })
    }

    fn data(self) -> &'static str {
        match self {
            CjkTable::Big5 => include_str!("../../data/cjk/Big5.txt"),
            CjkTable::Gb2312 => include_str!("../../data/cjk/GB2312.txt"),
            CjkTable::Jisx0208 => include_str!("../../data/cjk/JISX0208.txt"),
            CjkTable::Korean => include_str!("../../data/cjk/Korean.txt"),
            CjkTable::Pinyin => include_str!("../../data/cjk/Pinyin.txt"),
            CjkTable::Stroke => include_str!("../../data/cjk/Stroke.txt"),
            CjkTable::Zhuyin => include_str!("../../data/cjk/Zhuyin.txt"),
        }
    }

    fn index(self) -> usize {
        self as usize
    }
}

/// Korean: jamo primaries (`%jamo2prim`, DUCET 13.0.0).
const JAMO2PRIM: &[(u32, u16)] = &[
    (0x1100, 0x4175), (0x1101, 0x4176), (0x1102, 0x4177), (0x1103, 0x4178), (0x1105, 0x417A), (0x1106, 0x417B), (0x1107, 0x417C), (0x1109, 0x417E),
    (0x110A, 0x417F), (0x110B, 0x4180), (0x110C, 0x4181), (0x110E, 0x4183), (0x110F, 0x4184), (0x1110, 0x4185), (0x1111, 0x4186), (0x1112, 0x4187),
    (0x1161, 0x41F3), (0x1162, 0x41F4), (0x1163, 0x41F5), (0x1165, 0x41F7), (0x1166, 0x41F8), (0x1167, 0x41F9), (0x1168, 0x41FA), (0x1169, 0x41FB),
    (0x116A, 0x41FC), (0x116B, 0x41FD), (0x116C, 0x41FE), (0x116D, 0x41FF), (0x116E, 0x4200), (0x116F, 0x4201), (0x1170, 0x4202), (0x1171, 0x4203),
    (0x1172, 0x4204), (0x1173, 0x4205), (0x1174, 0x4206), (0x1175, 0x4207), (0x11A8, 0x4251), (0x11AB, 0x4254), (0x11AF, 0x4258), (0x11B7, 0x4260),
    (0x11B8, 0x4261), (0x11BC, 0x4265), (0x11BD, 0x4266),
];

/// A loaded table: code point -> weights. For the scalar tables the
/// vector is one primary; for Korean it is (secondary, primaries...).
type Loaded = HashMap<u32, Vec<u16>>;

fn hex(s: &str) -> u32 {
    u32::from_str_radix(s, 16).unwrap_or(0)
}

fn load(t: CjkTable) -> Loaded {
    let mut m: Loaded = HashMap::default();
    let data = t.data();
    if t == CjkTable::Korean {
        let mut prim: Vec<u16> = Vec::new();
        let mut wt: u16 = 0x20;
        for line in data.lines() {
            let c: Vec<&str> = line.split_whitespace().collect();
            if c.len() == 1 && c[0].starts_with(['A', 'B', 'C', 'D']) {
                let jamo = c[0].split_once(':').map_or(c[0], |(_, j)| j);
                // Perl: `map $jamo2prim{$_}`, undef for an unknown jamo (none occur)
                prim = jamo.split('-').map(|j| JAMO2PRIM.iter().find(|(k, _)| *k == hex(j)).map_or(0, |(_, p)| *p)).collect();
                wt = 0x20;
            } else {
                for x in c {
                    wt += 1;
                    let mut v = vec![wt];
                    v.extend(&prim);
                    m.insert(hex(x), v);
                }
            }
        }
        return m;
    }
    let skip_ranges = matches!(t, CjkTable::Pinyin | CjkTable::Stroke | CjkTable::Zhuyin);
    let mut wt: u32 = 0x8000;
    for line in data.lines() {
        for x in line.split_whitespace() {
            if !(skip_ranges && x.contains('-')) {
                m.insert(hex(x), vec![wt as u16]);
            }
            wt += 1;
        }
    }
    m
}

fn table(t: CjkTable) -> &'static Loaded {
    static T: [OnceLock<Loaded>; 7] = [const { OnceLock::new() }; 7];
    T[t.index()].get_or_init(|| load(t))
}

/// `getWt` through `overrideCJK` + `_pack_override` for code point `u`:
/// the collation elements, or None when the table has no weight for it
/// (the caller then derives them).
pub fn override_ce(t: CjkTable, u: u32) -> Option<Vec<Ce>> {
    let w = table(t).get(&u)?;
    let l4 = u as u16;
    if t == CjkTable::Korean {
        // weightKorean: ([p, s, 0x2, u], @rest primaries as scalars)
        let s = w[0];
        let mut out = vec![Ce { var: false, w: [w.get(1).copied().unwrap_or(0), s, 0x2, l4] }];
        out.extend(w.iter().skip(2).map(|p| Ce { var: false, w: [*p, 0x20, 0x2, l4] }));
        return Some(out);
    }
    Some(vec![Ce { var: false, w: [w[0], 0x20, 0x2, l4] }])
}
