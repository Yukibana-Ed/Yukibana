//! Business::ISBN 3.009 (with Business::ISBN::Data's RangeMessage.xml of
//! 2024-02-09, as bundled with biber 2.24): parsing, validity, ISBN-10/13
//! conversion and hyphenation.

use std::sync::OnceLock;

use crate::fxhash::HashMap;

/// `(prefix, group) -> publisher ranges (low, high, …)`.
struct Ranges {
    groups: HashMap<(String, String), Vec<String>>,
    /// `$MAX_COUNTRY_CODE_LENGTH`.
    max_group_len: usize,
}

fn ranges() -> &'static Ranges {
    static R: OnceLock<Ranges> = OnceLock::new();
    R.get_or_init(|| {
        let mut groups = HashMap::default();
        let mut maxg: Option<(u64, usize)> = None;
        for l in include_str!("../data/isbn-ranges.txt").lines() {
            let mut it = l.split(' ');
            let (Some(p), Some(g)) = (it.next(), it.next()) else { continue };
            let n: u64 = g.parse().unwrap_or(0);
            if maxg.is_none_or(|(m, _)| n >= m) {
                maxg = Some((n, g.len()));
            }
            groups.insert((p.to_string(), g.to_string()), it.map(str::to_string).collect());
        }
        Ranges { groups, max_group_len: maxg.map(|m| m.1).unwrap_or(5) }
    })
}

/// A parsed ISBN (a Business::ISBN10 or Business::ISBN13 object).
#[derive(Debug, Clone)]
pub struct Isbn {
    isbn: String,
    prefix: Option<String>,
    group: Option<String>,
    publisher: Option<String>,
    checksum: Option<char>,
    valid: bool,
}

/// `_common_format`: upper-case, keep `[0-9X]`, then 10 or 13 characters.
fn common_format(s: &str) -> Option<String> {
    let d: String = s.to_uppercase().chars().filter(|c| c.is_ascii_digit() || *c == 'X').collect();
    let b = d.as_bytes();
    let ok = (b.len() == 10 || b.len() == 13) && b[..b.len() - 1].iter().all(u8::is_ascii_digit);
    ok.then_some(d)
}

impl Isbn {
    /// `Business::ISBN->new`: `None` when the string does not look like an
    /// ISBN at all; otherwise an object that may be invalid.
    pub fn new(s: &str) -> Option<Isbn> {
        let isbn = common_format(s)?;
        let mut i = Isbn { isbn, prefix: None, group: None, publisher: None, checksum: None, valid: false };
        i.parse();
        Some(i)
    }

    fn is13(&self) -> bool {
        self.isbn.len() == 13
    }

    fn prefix_str(&self) -> &str {
        self.prefix.as_deref().unwrap_or("")
    }

    /// `_parse_isbn`: prefix, group, publisher, article, checksum in turn.
    fn parse(&mut self) {
        self.prefix = if self.is13() {
            let p = &self.isbn[..3];
            if p == "978" || p == "979" { Some(p.to_string()) } else { None }
        } else {
            Some(String::new())
        };
        if self.prefix.is_none() {
            return;
        }
        self.group = self.parse_group();
        if self.group.is_none() {
            return;
        }
        self.publisher = self.parse_publisher();
        if self.publisher.is_none() {
            return;
        }
        self.checksum = self.isbn.chars().last();
        self.valid = self.checksum == Some(self.compute_checksum());
    }

    fn data_prefix(&self) -> &str {
        if self.is13() { self.prefix_str() } else { "978" }
    }

    fn parse_group(&self) -> Option<String> {
        let r = ranges();
        let pl = self.prefix_str().len();
        for n in 1..=r.max_group_len {
            let t = self.isbn.get(pl..(pl + n).min(self.isbn.len()))?;
            if r.groups.contains_key(&(self.data_prefix().to_string(), t.to_string())) {
                return Some(t.to_string());
            }
        }
        None
    }

    fn parse_publisher(&self) -> Option<String> {
        let g = self.group.as_deref()?;
        let pairs = ranges().groups.get(&(self.data_prefix().to_string(), g.to_string()))?;
        let start = self.prefix_str().len() + g.len();
        let maxlen = self.isbn.len() - self.prefix_str().len() - g.len() - 2;
        let longest = &self.isbn[start..(start + maxlen).min(self.isbn.len())];
        for p in pairs.chunks(2) {
            let [lo, hi] = p else { break };
            let t = &longest[..lo.len().min(longest.len())];
            if t >= lo.as_str() && t <= hi.as_str() {
                return Some(t.to_string());
            }
        }
        None
    }

    fn compute_checksum(&self) -> char {
        let d: Vec<u32> = self.isbn.chars().map(|c| c.to_digit(10).unwrap_or(0)).collect();
        if self.is13() {
            let mut sum = 0;
            for i in (0..12).step_by(2) {
                sum += d[i] + 3 * d[i + 1];
            }
            char::from_digit((10 * (sum / 10 + 1) - sum) % 10, 10).unwrap_or('0')
        } else {
            let sum: u32 = (0..9).map(|i| (10 - i as u32) * d[i]).sum();
            match (11 - sum % 11) % 11 {
                10 => 'X',
                c => char::from_digit(c, 10).unwrap_or('0'),
            }
        }
    }

    /// `fix_checksum` and `_check_validity`.
    fn fix_checksum(&mut self) {
        let c = self.compute_checksum();
        self.isbn.pop();
        self.isbn.push(c);
        self.checksum = Some(c);
        self.valid = self.prefix.is_some() && self.group.is_some() && self.publisher.is_some();
    }

    /// `is_valid`: prefix, group and publisher known and the checksum right.
    pub fn is_valid(&self) -> bool {
        self.valid
    }

    /// `isbn`: the digits without hyphens.
    pub fn isbn(&self) -> &str {
        &self.isbn
    }

    /// `as_isbn13`.
    pub fn as_isbn13(&self) -> Option<Isbn> {
        let src = if self.is13() { self.as_string()?.replace('-', "") } else { format!("978{}", self.isbn) };
        let mut i = Isbn::new(&src)?;
        i.fix_checksum();
        Some(i)
    }

    /// `as_isbn10`: `None` for 979 ISBNs.
    pub fn as_isbn10(&self) -> Option<Isbn> {
        let src = if self.is13() {
            if self.prefix_str() != "978" {
                return None;
            }
            self.isbn[3..].to_string()
        } else {
            self.isbn.clone()
        };
        let mut i = Isbn::new(&src)?;
        i.fix_checksum();
        Some(i)
    }

    /// `as_string`: hyphenated by group and publisher; `None` when invalid.
    pub fn as_string(&self) -> Option<String> {
        if !self.valid {
            return None;
        }
        let pl = self.prefix_str().len();
        let gl = self.group.as_deref().map_or(0, str::len);
        let ul = self.publisher.as_deref().map_or(0, str::len);
        let mut pos = if self.is13() { vec![pl, pl + gl, pl + gl + ul, self.isbn.len() - 1] } else { vec![gl, gl + ul, 9] };
        pos.sort_unstable_by(|a, b| b.cmp(a));
        let mut s = self.isbn.clone();
        for p in pos {
            if (1..=12).contains(&p) {
                s.insert(p, '-');
            }
        }
        Some(s)
    }
}

/// `$DM_DATATYPES{isbn}`: is this a good ISBN?
pub fn is_good(s: &str) -> bool {
    Isbn::new(s).is_some_and(|i| i.is_valid())
}

/// Business::ISMN::Data's publisher tuples (lower, upper), sorted by lower bound.
const ISMN_TUPLES: &[(u64, Option<u64>)] = &[
    (0, Some(25)),
    (36, Some(37)),
    (39, Some(41)),
    (42, None),
    (43, Some(48)),
    (50, Some(60)),
    (65, None),
    (70, None),
    (75, None),
    (80, None),
    (81, Some(99)),
    (2000, Some(2150)),
    (2151, Some(2200)),
    (2201, Some(2300)),
    (2301, Some(2400)),
    (2600, Some(2605)),
    (2610, Some(2617)),
    (2700, Some(2701)),
    (3000, None),
    (3005, Some(3205)),
    (3440, Some(3445)),
    (3500, Some(3507)),
    (50000, Some(52000)),
    (52001, Some(53000)),
    (53001, Some(53010)),
    (55001, Some(55020)),
    (55030, None),
    (56000, Some(56500)),
    (57000, Some(57999)),
    (58000, Some(58199)),
    (59995, Some(59999)),
    (60001, Some(60002)),
    (65001, None),
    (66000, Some(66055)),
    (66050, Some(66100)),
    (66101, Some(66115)),
    (66130, Some(66140)),
    (66150, Some(66170)),
    (67300, Some(67310)),
    (68500, Some(68520)),
    (69080, Some(69095)),
    (69150, Some(69159)),
    (69200, Some(69224)),
    (700000, Some(705000)),
    (705001, Some(706000)),
    (706001, Some(706050)),
    (706201, Some(706250)),
    (706251, Some(706260)),
    (706300, Some(706349)),
    (706500, Some(706600)),
    (706650, Some(706660)),
    (706680, Some(706690)),
    (706700, Some(706710)),
    (706750, Some(706800)),
    (706850, Some(706900)),
    (707500, Some(707600)),
    (707700, Some(707750)),
    (708001, Some(709000)),
    (709001, Some(709100)),
    (710000, Some(710100)),
    (720000, Some(720200)),
    (720300, Some(720320)),
    (800000, Some(800199)),
    (801100, Some(801120)),
    (801150, Some(801179)),
    (801200, Some(801219)),
    (9000000, Some(9001000)),
    (9001001, Some(9001300)),
    (9001301, Some(9001600)),
    (9001601, Some(9001700)),
    (9001801, Some(9001900)),
    (9002000, Some(9002999)),
    (9004000, Some(9005000)),
    (9005001, Some(9005100)),
    (9005101, Some(9005200)),
    (9005201, Some(9005250)),
    (9005251, Some(9005260)),
    (9006000, Some(9006200)),
    (9006400, Some(9006500)),
    (9007000, Some(9007200)),
    (9007500, Some(9007600)),
    (9008000, Some(9008100)),
    (9009000, Some(9009100)),
    (9009500, Some(9009799)),
    (9009800, Some(9009850)),
    (9010001, Some(9010050)),
    (9012000, Some(9012099)),
    (9013000, Some(9013010)),
    (9013030, Some(9013079)),
    (9013100, Some(9013119)),
];

/// `$DM_DATATYPES{issn}`: Business::ISSN's `is_valid`.
pub fn issn_is_good(s: &str) -> bool {
    let d: String = s.to_uppercase().chars().filter(|c| c.is_ascii_digit() || *c == 'X').collect();
    let b = d.as_bytes();
    if b.len() != 8 || !b[..7].iter().all(u8::is_ascii_digit) {
        return false;
    }
    let sum: u32 = (0..7).map(|i| (8 - i as u32) * u32::from(b[i] - b'0')).sum();
    let c = match (11 - sum % 11) % 11 {
        10 => b'X',
        c => b'0' + c as u8,
    };
    b[7] == c
}

/// `$DM_DATATYPES{ismn}`: Business::ISMN 1.204's `is_valid == GOOD_ISMN`.
pub fn ismn_is_good(s: &str) -> bool {
    let d: String = s.to_uppercase().chars().filter(|c| c.is_ascii_digit() || *c == 'M').collect();
    let b = d.as_bytes();
    if b.len() != 10 || b[0] != b'M' || !b[1..].iter().all(u8::is_ascii_digit) {
        return false;
    }
    let len = match b[1] {
        b'0' => 3,
        b'1'..=b'3' => 4,
        b'4'..=b'6' => 5,
        b'7' | b'8' => 6,
        _ => 7,
    };
    let code: u64 = d[1..1 + len].parse().unwrap_or(0);
    let mut country = false;
    for (lo, hi) in ISMN_TUPLES {
        if hi.is_some_and(|h| code > h) {
            continue;
        }
        if code < *lo {
            break;
        }
        if code >= *lo && hi.is_some_and(|h| code <= h) {
            country = true;
            break;
        }
    }
    if !country {
        return false;
    }
    let mut sum = 9;
    for (i, c) in b[1..9].iter().enumerate() {
        sum += u32::from(c - b'0') * if i % 2 == 0 { 1 } else { 3 };
    }
    b[9] == b'0' + ((10 - sum % 10) % 10) as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn isbn() {
        let i = Isbn::new("1565922573").expect("parses");
        assert!(i.is_valid());
        assert_eq!(i.as_string().as_deref(), Some("1-56592-257-3"));
        assert_eq!(i.as_isbn13().and_then(|i| i.as_string()).as_deref(), Some("978-1-56592-257-0"));
        assert!(!is_good("90-7002-34-5"));
        assert_eq!(Isbn::new("978-0-596-52724-2").and_then(|i| i.as_isbn10()).map(|i| i.isbn().to_string()).as_deref(), Some("0596527241"));
    }
}
