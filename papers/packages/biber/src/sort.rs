//! Sorting: `generate_sortdataschema`, `_generatesortinfo` and the sort
//! dispatch of Biber::Internals, `sort_list` of Biber.pm, and the collators
//! of Biber::UCollate.

use std::cmp::Ordering;
use crate::fxhash::HashMap;

use crate::bcf::{Attrs, SortItem};
use crate::biber::{Biber, Fatal};
use crate::collate::{Collator, Normalization, Variable};
use crate::entry::{Entry, LabelDateInfo, Value};
use crate::section::{DataList, SortData};
use crate::unicode::{fc, nfc, nfd, nfkd};

fn truthy(s: &str) -> bool {
    !s.is_empty() && s != "0"
}

/// Biber's own tailorings (`%BIBER_TAILORINGS`): `fy` sorts y as i.
fn biber_tailoring(locale: &str, level: Option<u8>) -> Option<String> {
    let lang: String = crate::unicode::lc(locale).chars().take_while(|c| c.is_ascii_lowercase()).collect();
    if lang != "fy" {
        return None;
    }
    let mut root = Collator::new(locale, None);
    if let Some(l) = level {
        root.level = l;
    }
    if root.getlocale() != "default" {
        return None;
    }
    let v = root.view_sort_key("i");
    let i = v.trim_start_matches('[').split(|c: char| !c.is_ascii_hexdigit()).next().unwrap_or("").to_string();
    Some(format!("0079 ; [.{}.0021.0002] # y\n0059 ; [.{}.0021.0008] # Y\n", i, i))
}

/// `Biber::UCollate->new($locale, %collate_options)`.
pub fn biber_collator(locale: &str, opts: &HashMap<String, String>) -> Collator {
    let t = biber_tailoring(locale, None);
    let mut c = Collator::new(locale, t.as_deref());
    if let Some(l) = opts.get("level").and_then(|l| l.parse().ok()) {
        c.level = l;
    }
    if let Some(v) = opts.get("variable").or(opts.get("alternate")).and_then(|v| Variable::parse(v)) {
        c.variable = v;
    }
    if let Some(n) = opts.get("normalization") {
        c.normalization = match n.as_str() {
            "prenormalized" => Normalization::Prenormalized,
            "" | "undef" => Normalization::None,
            _ => Normalization::Nfd,
        };
    }
    if let Some(u) = opts.get("upper_before_lower") {
        c.upper_before_lower = truthy(u);
    }
    c
}

/// `Biber::UCollate->new_sortinit($locale)`: a level 1 collator.
pub fn sortinit_collator(locale: &str) -> Collator {
    let t = biber_tailoring(locale, Some(1));
    let mut c = Collator::new(locale, t.as_deref());
    c.level = 1;
    c
}

/// `isroman` (Text::Roman): a valid roman numeral, either case.
fn isroman(s: &str) -> bool {
    roman2int(s).is_some()
}

fn roman2int(s: &str) -> Option<i64> {
    if s.is_empty() {
        return None;
    }
    let up = s.to_ascii_uppercase();
    if !(s == up || s == s.to_ascii_lowercase()) {
        return None;
    }
    let val = |c: char| match c {
        'I' => Some(1),
        'V' => Some(5),
        'X' => Some(10),
        'L' => Some(50),
        'C' => Some(100),
        'D' => Some(500),
        'M' => Some(1000),
        _ => None,
    };
    let cs: Vec<i64> = up.chars().map(val).collect::<Option<Vec<_>>>()?;
    let mut total = 0;
    for i in 0..cs.len() {
        if i + 1 < cs.len() && cs[i] < cs[i + 1] {
            total -= cs[i];
        } else {
            total += cs[i];
        }
    }
    if !(1..4000).contains(&total) {
        return None;
    }
    // must be the canonical spelling
    if int2roman(total) == up { Some(total) } else { None }
}

fn int2roman(mut n: i64) -> String {
    let t = [(1000, "M"), (900, "CM"), (500, "D"), (400, "CD"), (100, "C"), (90, "XC"), (50, "L"), (40, "XL"), (10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I")];
    let mut s = String::new();
    for (v, r) in t {
        while n >= v {
            s.push_str(r);
            n -= v;
        }
    }
    s
}

/// Unicode::UCD `num`: the value of a digit string of one script.
fn ucd_num(s: &str) -> Option<String> {
    if s.is_empty() {
        return None;
    }
    let mut zero = None;
    let mut v: u128 = 0;
    for c in s.chars() {
        let d = crate::unicode::digit_value(c)?;
        let z = c as u32 - d;
        if zero.is_some_and(|x| x != z) {
            return None;
        }
        zero = Some(z);
        v = v.checked_mul(10)?.checked_add(d as u128)?;
    }
    Some(v.to_string())
}

/// `_process_sort_attributes`.
fn process_sort_attributes(s: String, a: &Attrs) -> String {
    if s == "0" {
        return "BIBERZERO".into();
    }
    if a.is_empty() || s.is_empty() {
        return s;
    }
    let mut s = s;
    let g = |k: &str| a.get(k).map(String::as_str).filter(|v| truthy(v));
    if g("substring_width").is_some() || g("substring_side").is_some() {
        let w: i64 = g("substring_width").and_then(|v| v.parse().ok()).unwrap_or(4);
        let side = g("substring_side").unwrap_or("left");
        let gs: Vec<&str> = crate::gcstring::graphemes(&s);
        let n = gs.len() as i64;
        let (start, len) = if side == "right" { ((n - w).max(0), w.min(n)) } else { (0, w) };
        s = gs.iter().skip(start as usize).take(len.max(0) as usize).copied().collect();
    }
    if g("pad_side").is_some() || g("pad_width").is_some() || g("pad_char").is_some() {
        let w: i64 = g("pad_width").and_then(|v| v.parse().ok()).unwrap_or(4);
        let side = g("pad_side").unwrap_or("left");
        let ch = g("pad_char").unwrap_or("0");
        let len = crate::gcstring::gc_len(&s) as i64;
        let pl = w - len;
        if pl > 0 {
            let pad = ch.repeat(pl as usize);
            if side == "left" {
                s = format!("{}{}", pad, s);
            } else if side == "right" {
                s = format!("{}{}", s, pad);
            }
        }
    }
    s
}

/// Sort data schema of a list's sort set.
#[derive(Clone, Debug)]
struct Schema {
    int: bool,
    desc: bool,
    mixed: bool,
}

/// One extracted sort key component.
enum K {
    Num(f64),
    Str(Vec<u16>),
}

impl Biber<'_> {
    fn sortingtemplate_for(&self, dl: &DataList) -> Option<crate::config::SortingTemplate> {
        let t = self.cfg.sortingtemplate.get(&dl.sortingtemplatename).filter(|t| !t.spec.is_empty() || !t.locale.is_empty());
        t.or_else(|| self.cfg.sortingtemplate.get(&self.cfg.sortingtemplatename())).cloned()
    }

    /// `generate_sortinfo` (with `_generatesortinfo`).
    pub fn generate_sortinfo(&self, dl: &mut DataList) {
        let Some(st) = self.sortingtemplate_for(dl) else { return };
        let secnum = self.cur_secnum();
        for key in dl.keys.clone() {
            let Some(be) = self.section().bibentry(&key) else { continue };
            let mut sortobj: Vec<String> = Vec::new();
            let mut szero = false;
            let mut sort_final = String::new();
            let mut suppress_final = true;
            for sortset in &st.spec {
                let mut s = String::new();
                let is_final = sortset.opts.get("final").is_some_and(|v| truthy(v));
                for item in &sortset.items {
                    let out = self.dispatch_sorting(&item.field, &key, be, dl, item).unwrap_or_default();
                    if truthy(&out) {
                        if is_final {
                            sort_final = out;
                            break;
                        }
                        s = out;
                        break;
                    }
                }
                if s == "BIBERZERO" {
                    szero = true;
                    s = "0".into();
                }
                if !sort_final.is_empty() && sort_final != "0" {
                    let f = if sort_final == "BIBERZERO" { "0".to_string() } else { sort_final.clone() };
                    sortobj.push(if suppress_final { String::new() } else { f });
                    suppress_final = false;
                } else {
                    sortobj.push(s);
                }
            }
            let ss = sortobj.join(",");
            if std::env::var_os("BIBER_RS_SORTDEBUG").is_some() {
                eprintln!("sortobj {} -> {:?}", key, sortobj);
            }
            if truthy(&ss) || szero {
                let pre = self.cfg.blx_str(Some(&secnum), "presort", Some(be.entrytype()), Some(&key));
                let mut rest = ss.as_str();
                if let Some(r) = rest.strip_prefix(pre.as_str()) {
                    if r.starts_with(',') {
                        rest = r.trim_start_matches(',');
                    }
                }
                let ns = crate::utils::normalise_string(rest);
                let init: String = crate::gcstring::gc_substr(&ns, 0, 1);
                dl.state.sortinitdata.insert(key.clone(), init);
            }
            dl.state.sortdata.insert(key.clone(), SortData { joined: ss, parts: sortobj });
        }
    }

    fn dispatch_sorting(&self, field: &str, key: &str, be: &Entry, dl: &DataList, item: &SortItem) -> Option<String> {
        let a = &item.attrs;
        let bee = be.entrytype();
        if let Some(crate::config::BlxVal::Set(se)) = self.cfg.get_blx(None, "sortexclusion", Some(bee), None) {
            if se.contains(field) {
                return Some(String::new());
            }
        }
        if let Some(crate::config::BlxVal::Set(se)) = self.cfg.get_blx(None, "sortexclusion", Some("*"), None) {
            if se.contains(field) {
                match self.cfg.get_blx(None, "sortinclusion", Some(bee), None) {
                    Some(crate::config::BlxVal::Set(si)) => {
                        if !si.contains(field) {
                            return Some(String::new());
                        }
                    }
                    _ => return Some(String::new()),
                }
            }
        }
        if a.get("literal").is_some_and(|v| truthy(v)) {
            return Some(process_sort_attributes(field.to_string(), a));
        }
        let secnum = self.cur_secnum();
        let sec = self.section();
        let beh = self.version.behaviour();
        let r = match field {
            "citecount" | "intciteorder" if !(if field == "citecount" { beh.sort_citecount } else { beh.allkeys_order }) => {
                self.unsortable(field);
                return None;
            }
            "citeorder" => {
                let ko = self.cfg.get_keyorder(&secnum, key);
                if sec.allkeys {
                    let pos = sec.get_orig_order_citekeys().iter().position(|k| k == key).map(|p| p as i64).unwrap_or(-1);
                    let biborder = self.cfg.get_keyorder_max(&secnum) + pos + 1;
                    let ako = self.cfg.get_keyorder(&secnum, "*");
                    if let (Some(k), Some(a)) = (ko, ako) {
                        if a < k {
                            return Some(biborder.to_string());
                        }
                    }
                    match ko {
                        Some(k) if k != 0 => k.to_string(),
                        _ => biborder.to_string(),
                    }
                } else {
                    match ko {
                        Some(k) if k != 0 => k.to_string(),
                        _ => String::new(),
                    }
                }
            }
            "citecount" => sec.get_citecount(key).to_string(),
            "intciteorder" => self.cfg.get_internal_keyorder(&secnum, key).map(|v| v.to_string()).unwrap_or_default(),
            "labelalpha" => process_sort_attributes(dl.get_entryfield(key, "sortlabelalpha").unwrap_or("").to_string(), a),
            "labelname" => match &be.labelname_info {
                Some(l) => return self.dispatch_sorting(l, key, be, dl, item),
                None => String::new(),
            },
            "labeltitle" => match &be.labeltitle_info {
                Some(l) => return self.dispatch_sorting(l, key, be, dl, item),
                None => String::new(),
            },
            "labelyear" | "labelmonth" | "labelday" => match &be.labeldate_info {
                Some(LabelDateInfo::Field(f)) => {
                    let lf = match field {
                        "labelyear" => Some(f.year.clone()),
                        "labelmonth" => f.month.clone(),
                        _ => f.day.clone(),
                    };
                    match lf {
                        Some(lf) => return self.dispatch_sorting(&lf, key, be, dl, item),
                        None => String::new(),
                    }
                }
                _ => String::new(),
            },
            "presort" => process_sort_attributes(self.cfg.blx_str(Some(&secnum), "presort", Some(bee), Some(key)), a),
            "sortname" => {
                let anyuse = self.dm.get_fields_of_type("list", &["name"], None).iter().any(|f| self.bf(&format!("use{}", f), bee, key));
                if be.truthy("sortname") && anyuse {
                    self.translit("sortname", be, process_sort_attributes(self.namestring(key, "sortname", dl), a))
                } else {
                    String::new()
                }
            }
            "entrytype" => process_sort_attributes(bee.to_string(), a),
            "entrykey" => process_sort_attributes(key.to_string(), a),
            "editoratype" | "editorbtype" | "editorctype" => {
                if self.bf("useeditor", bee, key) && be.truthy(field) {
                    self.translit(field, be, process_sort_attributes(be.get_str(field).to_string(), a))
                } else {
                    String::new()
                }
            }
            _ => {
                if !self.dm.is_field(field) {
                    self.unsortable(field);
                    return None;
                }
                let ft = self.dm.get_fieldtype(field).unwrap_or("");
                let dt = self.dm.get_datatype(field).unwrap_or("");
                match (ft, dt) {
                    ("list", "name") => {
                        let uo = format!("use{}", field);
                        if self.opt_scoped(&uo) && !self.bf(&uo, bee, key) {
                            String::new()
                        } else if be.get(field).is_some_and(Value::truthy) {
                            self.translit(field, be, process_sort_attributes(self.namestring(key, field, dl), a))
                        } else {
                            String::new()
                        }
                    }
                    ("field", "verbatim" | "uri") => {
                        let v = be.get_str(field);
                        if v.is_empty() { String::new() } else { process_sort_attributes(self.normalise_string_sort(v, field), a) }
                    }
                    ("field", "literal" | "key") => {
                        let v = be.get_str(field);
                        if v.is_empty() { String::new() } else { self.translit(field, be, process_sort_attributes(self.normalise_string_sort(v, field), a)) }
                    }
                    ("field", "integer" | "datepart") => {
                        let v = be.get_str(field);
                        if v.is_empty() {
                            String::new()
                        } else {
                            let mut f = v.to_string();
                            let k = nfkd(&f);
                            if isroman(&k) && !self.bf("noroman", bee, key) {
                                f = roman2int(&k).map(|n| n.to_string()).unwrap_or(f);
                            }
                            let f = ucd_num(&f).unwrap_or(f);
                            process_sort_attributes(f, a)
                        }
                    }
                    ("list", "literal" | "key") => {
                        if be.get(field).is_some() {
                            self.translit(field, be, process_sort_attributes(self.liststring(key, be, field, false), a))
                        } else {
                            String::new()
                        }
                    }
                    ("list", "verbatim" | "uri") => {
                        if be.get(field).is_some() {
                            process_sort_attributes(self.liststring(key, be, field, true), a)
                        } else {
                            String::new()
                        }
                    }
                    _ => {
                        self.unsortable(field);
                        return None;
                    }
                }
            }
        };
        Some(r)
    }

    /// The warning `_dispatch_sorting` gives for a field it cannot sort on.
    fn unsortable(&self, field: &str) {
        let msg = if self.version.behaviour().entrytype_in_messages {
            format!("Field '{field}' in sorting template is not a sortable field")
        } else {
            format!("Unknown field '{field}' found in sorting template")
        };
        self.pending_warnings.borrow_mut().push(msg);
    }

    /// `_translit`: `s` through the first `translit` rule of the entry's
    /// type that applies to the entry's langid and to `target` (a field,
    /// `sortname`, `*` or a datafield set), else unchanged.
    fn translit(&self, target: &str, be: &Entry, s: String) -> String {
        let Some(crate::config::BlxVal::Translit(trs)) = self.cfg.get_blx(None, "translit", Some(be.entrytype()), None) else { return s };
        for tr in trs.iter() {
            if let Some(langids) = &tr.langids {
                let langid = be.get_str("langid");
                if langid.is_empty() || !split_commas(langids).any(|l| fc(l) == fc(langid)) {
                    continue;
                }
            }
            if crate::unicode::lc(&tr.target) == "*" || tr.target == target || self.dfs_get(&tr.target).is_some_and(|m| m.iter().any(|f| f == target)) {
                let (from, to) = (crate::unicode::lc(&tr.from), crate::unicode::lc(&tr.to));
                if self.translit_seen.borrow_mut().insert(format!("{from}\u{10FFFD}{to}")) && !crate::translit::valid_pair(&from, &to) {
                    self.pending_warnings.borrow_mut().push(format!("Invalid transliteration from/to pair ({from}/{to})"));
                }
                return crate::translit::call_transliterator(&from, &to, &s);
            }
        }
        s
    }

    fn liststring(&self, key: &str, be: &Entry, field: &str, verbatim: bool) -> String {
        let Some(items) = be.get_list(field) else { return String::new() };
        let bee = be.entrytype();
        let mut items: Vec<String> = items.clone();
        let mut truncated = false;
        if items.len() as i64 > self.bi("maxitems", bee, key) {
            truncated = true;
            items.truncate(self.bi("minitems", bee, key).max(0) as usize);
        }
        let mut s = if verbatim { items.iter().map(|i| self.strip_nosort(i, field)).collect::<Vec<_>>().join("!") } else { items.iter().map(|i| self.normalise_string_sort(i, field)).collect::<Vec<_>>().join("!") };
        let t = s.trim_end_matches(crate::unicode::is_space).len();
        s.truncate(t);
        if truncated {
            s.push('\u{10FFFD}');
        }
        s
    }

    /// `_namestring`.
    fn namestring(&self, key: &str, field: &str, dl: &DataList) -> String {
        let be = self.section().bibentry(key).expect("entry");
        let bee = be.entrytype();
        let Some(names) = be.get_names(field) else { return String::new() };
        let secnum = self.cur_secnum();
        let count = names.count();
        let mut useprefix = self.bo("useprefix", bee, key);
        let mut snkname = self.cfg.get_blx(Some(&secnum), "sortingnamekeytemplatename", None, Some(key)).and_then(|v| v.as_str()).map(str::to_string).unwrap_or_else(|| dl.sortingnamekeytemplatename.clone());
        if let Some(v) = names.opt("sortingnamekeytemplatename") {
            snkname = v.to_string();
        }
        let tmpsnk = self.cfg.sortingnamekeytemplate.get(&snkname);
        let nld = dl.nld(names.id);
        let mut visible = nld.map(|d| d.vissort).unwrap_or(0);
        if tmpsnk.is_some_and(|t| t.visibility == "cite") {
            visible = nld.map(|d| d.viscite).unwrap_or(0);
        }
        if let Some(v) = names.opt("useprefix") {
            useprefix = v.to_string();
        }
        let mut s = String::new();
        let sec = self.section();
        let nuseprefixes = self.per_name(names.first_n(visible), "useprefix", &useprefix, false);
        let nsnks = self.per_name(names.first_n(visible), "sortingnamekeytemplatename", &snkname, false);
        for ((n, nuseprefix), nsnk) in names.first_n(visible).iter().zip(nuseprefixes).zip(nsnks) {
            let Some(snk) = self.cfg.sortingnamekeytemplate.get(&nsnk) else { continue };
            for kp in &snk.template {
                let mut kps = String::new();
                for (i, np) in kp.iter().enumerate() {
                    let pad = self.version.behaviour().sort_pad_every_part || i + 1 == kp.len();
                    if np.ptype == "namepart" {
                        let npn = &np.value;
                        let useopt = np.use_.as_ref().map(|_| format!("use{}", npn));
                        let mut useoptval = useopt.as_ref().map(|o| crate::utils::perl_num(&self.bo(o, bee, key))).unwrap_or(0.0);
                        if useopt.as_deref() == Some("useprefix") {
                            useoptval = crate::utils::perl_num(&self.cfg.map_boolean_tonum("useprefix", &nuseprefix));
                        }
                        let p = n.namepart(npn);
                        if truthy(p) {
                            let ok = match &np.use_ {
                                None => true,
                                Some(u) => useoptval == crate::utils::perl_num(u),
                            };
                            if ok {
                                let (st, len) = if np.inits.as_deref().is_some_and(truthy) {
                                    (self.normalise_string_sort(&n.initials(npn).join(""), field), sec.get_np_length(&format!("{}-i", npn)))
                                } else {
                                    (self.normalise_string_sort(p, field), sec.get_np_length(npn))
                                };
                                let c = if self.version.behaviour().sort_pad_nfd { st } else { nfc(&st) };
                                let cl = c.chars().count();
                                let padded = if pad && cl < len { format!("{}{}", c, " ".repeat(len - cl)) } else { c };
                                kps.push_str(&nfd(&padded));
                            }
                        }
                    } else if np.ptype == "literal" {
                        kps.push_str(&np.value);
                    }
                }
                if !kps.is_empty() && kps != "0" {
                    s.push_str(&kps);
                }
            }
        }
        let mut nso = self.bf("nosortothers", bee, key);
        if let Some(v) = names.opt("nosortothers") {
            nso = truthy(v);
        }
        if !nso && visible < count {
            s.push('\u{10FFFD}');
        }
        s
    }

    /// `sort_list`.
    pub fn sort_list(&mut self, dl: &mut DataList) -> Result<(), Fatal> {
        let Some(st) = self.sortingtemplate_for(dl) else { return Ok(()) };
        // generate_sortdataschema
        let schemas: Vec<Schema> = st
            .spec
            .iter()
            .map(|ss| {
                let desc = ss.opts.get("sort_direction").is_some_and(|v| v == "descending");
                let first = ss.items.first().map(|i| i.field.as_str()).unwrap_or("");
                let int = self.dm.sort_is_int(first);
                let mixed = int && ss.items.iter().skip(1).any(|i| if i.attrs.get("literal").is_some_and(|v| truthy(v)) { !crate::utils::looks_like_number(&i.field) } else { !self.dm.sort_is_int(&i.field) });
                Schema { int, desc, mixed }
            })
            .collect();
        let blxloc = self.cfg.blx_str(None, "sortlocale", None, None);
        let llocale = crate::utils::locale2bcp47(if truthy(&st.locale) { &st.locale } else { &blxloc });
        let sortlocale_opt = self.cfg.gets("sortlocale").to_string();
        let thislocale = if truthy(&sortlocale_opt) { sortlocale_opt.clone() } else { llocale };
        let mut collopts: HashMap<String, String> = self.cfg.collate_options.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
        let sortcase = self.cfg.flag("sortcase");
        let sortupper = self.cfg.flag("sortupper");
        if !sortcase {
            collopts.insert("level".into(), "2".into());
        }
        collopts.insert("upper_before_lower".into(), if sortupper { "1".into() } else { "0".into() });
        let base = biber_collator(&thislocale, &collopts);
        let mut colls: Vec<Collator> = Vec::new();
        let mut cache_loc: HashMap<String, usize> = HashMap::default();
        let _ = &mut cache_loc;
        for ss in &st.spec {
            let mut c = match ss.opts.get("locale").map(|l| crate::utils::locale2bcp47(l)) {
                Some(sl) if sl != thislocale && !truthy(&sortlocale_opt) => biber_collator(&sl, &collopts),
                _ => base.clone(),
            };
            let mut level: u8 = collopts.get("level").and_then(|l| l.parse().ok()).unwrap_or(4);
            let mut ubl = sortupper;
            if let Some(sc) = ss.opts.get("sortcase") {
                if truthy(sc) != sortcase {
                    level = if truthy(sc) { 4 } else { 2 };
                }
            }
            if let Some(su) = ss.opts.get("sortupper") {
                if truthy(su) != sortupper {
                    ubl = truthy(su);
                }
            }
            c.level = level;
            c.upper_before_lower = ubl;
            colls.push(c);
        }
        let mut cache: Vec<HashMap<String, Vec<u16>>> = vec![HashMap::default(); colls.len()];
        let mut keyed: Vec<(Vec<K>, String)> = Vec::with_capacity(dl.keys.len());
        for k in &dl.keys {
            let parts = dl.state.sortdata.get(k).map(|d| d.parts.clone()).unwrap_or_default();
            let mut d = Vec::new();
            for (i, sf) in parts.iter().enumerate() {
                let Some(sc) = schemas.get(i) else { break };
                let mut strkey = |s: &str| cache[i].entry(s.to_string()).or_insert_with(|| colls[i].sort_key(s)).clone();
                if sc.int {
                    if crate::utils::looks_like_number(sf) {
                        d.push(K::Num(crate::utils::perl_num(sf)));
                        if sc.mixed {
                            d.push(K::Str(Vec::new()));
                        }
                    } else {
                        d.push(K::Num(2000000000.0));
                        if sc.mixed {
                            d.push(K::Str(strkey(sf)));
                        }
                    }
                } else {
                    d.push(K::Str(strkey(sf)));
                }
            }
            keyed.push((d, k.clone()));
        }
        let mut dirs: Vec<bool> = Vec::new();
        for s in &schemas {
            dirs.push(s.desc);
            if s.mixed {
                dirs.push(s.desc);
            }
        }
        keyed.sort_by(|a, b| {
            for (i, (x, y)) in a.0.iter().zip(b.0.iter()).enumerate() {
                let o = match (x, y) {
                    (K::Num(p), K::Num(q)) => p.partial_cmp(q).unwrap_or(Ordering::Equal),
                    (K::Str(p), K::Str(q)) => p.cmp(q),
                    _ => Ordering::Equal,
                };
                let o = if dirs.get(i).copied().unwrap_or(false) { o.reverse() } else { o };
                if o != Ordering::Equal {
                    return o;
                }
            }
            Ordering::Equal
        });
        dl.keys = keyed.into_iter().map(|(_, k)| k).collect();
        let _ = fc("");
        Ok(())
    }
}

/// Perl `split(/\s*,\s*/, $s)` (trailing empty fields dropped).
fn split_commas(s: &str) -> impl Iterator<Item = &str> {
    let v: Vec<&str> = s.split(',').map(|x| x.trim_matches(crate::unicode::is_space)).collect();
    let n = v.iter().rposition(|x| !x.is_empty()).map_or(0, |i| i + 1);
    v.into_iter().take(n)
}
