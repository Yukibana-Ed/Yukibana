//! labelalpha generation: `_genlabel`, `_labelpart`, `_dispatch_label`,
//! the `_label_*` routines and `_process_label_attributes` with its "v"
//! (per-name) and "l" (per-list) disambiguation caches, from
//! Biber::Internals. Owner area "labels" (see ARCHITECTURE.md).
//!
//! Perl hash order: the "v" cache walks the distinct strings of a field in
//! hash order and the first string to reach a unique prefix wins, so for
//! some inputs biber's own output varies between runs. This port walks them
//! sorted. The "l" cache's ambiguity sets are also walked sorted.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::rc::Rc;

use unicode_segmentation::UnicodeSegmentation;

use crate::bcf::{Attrs, LabelPart};
use crate::biber::Biber;
use crate::config::BlxVal;
use crate::entry::{Entry, Names};
use crate::section::DataList;
use crate::utils::{escape_label, normalise_string_label, parse_range_parts, unescape_label};

/// The "v" (per-name width) disambiguation cache of one field.
#[derive(Debug, Default)]
pub struct VCache {
    /// string -> (substrings of increasing length, minimal index, name index)
    entries: HashMap<String, (Vec<String>, Option<usize>, i64)>,
    /// string -> global index override (substring_width with "f")
    globalindices: HashMap<String, usize>,
}

/// The "l" (per-list) disambiguation cache: per citekey, per name.
#[derive(Debug, Default)]
pub struct LCache {
    data: Vec<Vec<String>>,
}

/// `Unicode::GCString->new($s)->length`.
fn gc_len(s: &str) -> usize {
    s.graphemes(true).count()
}

/// `Unicode::GCString->new($s)->substr($off, $len)->as_string`, with a
/// negative offset counting from the end.
fn gc_substr(s: &str, off: i64, len: i64) -> String {
    let g: Vec<&str> = s.graphemes(true).collect();
    let n = g.len() as i64;
    let start = if off < 0 { (n + off).max(0) } else { off.min(n) };
    let end = if len < 0 { (n + len).max(start) } else { (start + len).min(n) };
    g[start as usize..end as usize].concat()
}

/// Perl truthiness of an attribute.
fn attr_true(a: &Attrs, k: &str) -> bool {
    a.get(k).is_some_and(|v| !v.is_empty() && v != "0")
}

/// `parse_range`: (start, end) with a missing start defaulting to 1.
fn parse_range(s: &str) -> (Option<String>, Option<String>) {
    match parse_range_parts(s) {
        Some((a, true, b)) => (Some(a.unwrap_or_else(|| "1".into())), b),
        Some((a, false, _)) => (Some("1".into()), a),
        None => (Some("1".into()), None),
    }
}

/// `parse_range_alt`: (start, end) of a range, or None when not a range.
fn parse_range_alt(s: &str) -> Option<(Option<String>, Option<String>)> {
    match parse_range_parts(s) {
        Some((a, true, b)) => Some((a, b)),
        _ => None,
    }
}

fn num(s: &str) -> i64 {
    crate::utils::perl_num(s) as i64
}

/// `_label_listdisambiguation`: the shortest prefixes of each name that
/// keep each list of names distinct from the others.
fn label_listdisambiguation(strings: &[Vec<String>]) -> LCache {
    let mut substr_map: Vec<Vec<usize>> = strings.iter().map(|r| vec![1; r.len()]).collect();
    let mut data: Vec<Option<Vec<String>>> = vec![None; strings.len()];
    let mut name_map: HashMap<usize, usize> = HashMap::new();

    // keys: joined substring -> (indices, last index, strings)
    let do_substr = |data: &Vec<Option<Vec<String>>>, substr_map: &Vec<Vec<usize>>| -> BTreeMap<String, (Vec<usize>, Vec<String>)> {
        let mut keys: BTreeMap<String, (Vec<usize>, Vec<String>)> = BTreeMap::new();
        for (i, row) in strings.iter().enumerate() {
            if data[i].is_some() {
                continue;
            }
            let s: Vec<String> = row.iter().enumerate().map(|(j, x)| gc_substr(x, 0, substr_map[i][j] as i64)).collect();
            let e = keys.entry(s.concat()).or_default();
            e.0.push(i);
            e.1 = s;
        }
        keys
    };
    let mut keys = do_substr(&data, &substr_map);
    let mut guard = 0usize;
    while data.iter().any(Option::is_none) {
        guard += 1;
        if guard > 100_000 {
            for d in data.iter_mut().filter(|d| d.is_none()) {
                *d = Some(Vec::new());
            }
            break;
        }
        let mut ambiguity: Vec<Vec<usize>> = Vec::new();
        for (_, (indices, s)) in keys.iter() {
            if indices.len() > 1 {
                ambiguity.push(indices.clone());
            } else {
                data[indices[0]] = Some(s.clone());
            }
        }
        for amb in &ambiguity {
            let astrings: Vec<&Vec<String>> = amb.iter().map(|i| &strings[*i]).collect();
            if astrings.iter().all(|s| *s == astrings[0]) {
                data[amb[0]] = Some(astrings[0].iter().map(|x| gc_substr(x, 0, 1)).collect());
            } else {
                for (i, si) in astrings.iter().enumerate() {
                    let check: Vec<&Vec<String>> = astrings.iter().enumerate().filter(|(k, s)| *k != i && ***s != ***si).map(|(_, s)| *s).collect();
                    let len = astrings[0].len();
                    for j in 0..len {
                        let cur = si.get(j).map(String::as_str).unwrap_or("");
                        if !check.iter().any(|c| c.get(j).map(String::as_str).unwrap_or("") == cur) {
                            name_map.insert(amb[i], j);
                            break;
                        }
                    }
                }
                let first = amb[0];
                let pos = name_map.get(&first).copied().unwrap_or(0);
                if let Some(m) = substr_map[first].get_mut(pos) {
                    *m += 1;
                }
            }
            keys = do_substr(&data, &substr_map);
        }
        if ambiguity.is_empty() {
            keys = do_substr(&data, &substr_map);
        }
    }
    LCache { data: data.into_iter().map(Option::unwrap_or_default).collect() }
}

impl Biber<'_> {
    /// `_genlabel`: the entry's (label, sortlabel) from the labelalpha
    /// template for its entry type. Always returns a pair (empty strings
    /// when no template applies).
    pub fn genlabel(&mut self, key: &str, dl: &DataList) -> Option<(String, String)> {
        let secnum = self.cur_secnum();
        let bee = self.section().bibentry(key)?.entrytype().to_string();
        let tmpl = match self.cfg.get_blx(Some(&secnum), "labelalphatemplate", Some(&bee), None) {
            Some(BlxVal::LabelAlpha(t)) => Rc::clone(t),
            _ => return Some((String::new(), String::new())),
        };
        let mut label = String::new();
        let mut slabel = String::new();
        for el in &tmpl.elements {
            let (l, s, fin) = self.labelpart(&el.parts, key, dl);
            label.push_str(&l);
            slabel.push_str(&s);
            if fin {
                break;
            }
        }
        Some((label, slabel))
    }

    /// `_labelpart`: the first part of a label element that yields a
    /// label; the flag is set when that part is `final`.
    fn labelpart(&mut self, parts: &[LabelPart], key: &str, dl: &DataList) -> (String, String, bool) {
        let secnum = self.cur_secnum();
        let Some(be) = self.section().bibentry(key).cloned() else { return (String::new(), String::new(), false) };
        let bee = be.entrytype().to_string();
        let maxan = self.cfg.blx_int(Some(&secnum), "maxalphanames", Some(&bee), Some(key));
        let minan = self.cfg.blx_int(Some(&secnum), "minalphanames", Some(&bee), Some(key));
        let namefields = self.dm.get_fields_of_type("list", &["name"], None);
        let mut lp = String::new();
        let mut slp = String::new();
        for part in parts {
            let mut attrs = part.attrs.clone();
            attrs.entry("substring_fixed_threshold".into()).or_insert_with(|| "1".into());
            if let Some(inc) = attrs.get("ifnames").filter(|v| !v.is_empty() && *v != "0").cloned() {
                let mut f = part.content.clone();
                if f == "labelname" {
                    f = be.labelname_info.clone().unwrap_or_default();
                }
                if namefields.iter().any(|n| *n == f) {
                    let Some(names) = be.get_names(&f) else { continue };
                    let total = names.count() as i64;
                    let visible = if total > maxan { minan } else { total };
                    if inc.chars().all(|c| c.is_ascii_digit()) {
                        if visible != num(&inc) {
                            continue;
                        }
                    } else {
                        let r = parse_range_alt(&inc);
                        let ok = match r {
                            None => visible >= 0,
                            Some((None, Some(b))) => visible <= num(&b),
                            Some((Some(a), None)) => visible >= num(&a),
                            Some((Some(a), Some(b))) => visible >= num(&a) && visible <= num(&b),
                            Some((None, None)) => true,
                        };
                        if !ok {
                            continue;
                        }
                    }
                }
            }
            let (a, b) = self.dispatch_label(&part.content, &attrs, key, &be, dl);
            let got = !a.is_empty() && a != "0";
            lp.push_str(&a);
            slp.push_str(&b);
            if got {
                return (lp, slp, attr_true(&attrs, "final"));
            }
        }
        (lp, slp, false)
    }

    /// `_dispatch_label`: special label fields, data model fields (names
    /// or others), else a literal string.
    fn dispatch_label(&mut self, content: &str, attrs: &Attrs, key: &str, be: &Entry, dl: &DataList) -> (String, String) {
        match content {
            "label" | "shorthand" | "sortkey" => self.label_basic(content, true, attrs, key, be, dl),
            "citekey" | "entrykey" => {
                let k = self.process_label_attributes(key, dl, &[(key.to_string(), Attrs::new())], attrs, Some(content), None, 0);
                let u = unescape_label(&k);
                (k, u)
            }
            "labelname" => self.label_name("labelname", attrs, key, be, dl),
            "labeltitle" | "labelmonth" | "labelday" | "labelyear" => self.label_basic(content, false, attrs, key, be, dl),
            _ if !self.dm.is_field(content) => {
                let u = unescape_label(content);
                (escape_label(&u), u)
            }
            _ if self.dm.field_is_type("list", "name", content) => self.label_name(content, attrs, key, be, dl),
            _ => self.label_basic(content, false, attrs, key, be, dl),
        }
    }

    /// `_label_basic`: a field's value, normalised unless `nostrip`.
    fn label_basic(&mut self, field: &str, nostrip: bool, attrs: &Attrs, key: &str, be: &Entry, dl: &DataList) -> (String, String) {
        let raw = be.get_str(field);
        let f = if nostrip { raw.to_string() } else { self.normalise_label(raw) };
        if f.is_empty() || f == "0" {
            return (String::new(), String::new());
        }
        let b = self.process_label_attributes(key, dl, &[(f, Attrs::new())], attrs, Some(field), None, 0);
        let u = unescape_label(&b);
        (b, u)
    }

    fn normalise_label(&self, s: &str) -> String {
        let res: Vec<crate::regex::PerlRegex> = self.cfg.nolabel_re.iter().map(|r| (**r).clone()).collect();
        normalise_string_label(s, &res)
    }

    /// `_label_name`: label text from a name list, using the
    /// labelalphanametemplate for each name, the `names` range, `namessep`
    /// and alphaothers.
    fn label_name(&mut self, namename: &str, attrs: &Attrs, key: &str, be: &Entry, dl: &DataList) -> (String, String) {
        let secnum = self.cur_secnum();
        let bee = be.entrytype().to_string();
        let mut useprefix = self.cfg.blx_str(Some(&secnum), "useprefix", Some(&bee), Some(key));
        let alphaothers = self.cfg.get_blx(None, "alphaothers", Some(&bee), None).and_then(|v| v.as_str()).map(str::to_string);
        let sortalphaothers = self.cfg.get_blx(None, "sortalphaothers", Some(&bee), None).and_then(|v| v.as_str()).map(str::to_string);
        let mut lantname = dl.labelalphanametemplatename.clone();
        if let Some(v) = self.cfg.get_blx(Some(&secnum), "labelalphanametemplatename", None, Some(key)).and_then(|v| v.as_str()) {
            lantname = v.to_string();
        }
        let Some(lni) = be.labelname_info.clone() else { return (String::new(), String::new()) };
        let realname = if namename == "labelname" { lni } else { namename.to_string() };
        let lnameopt = realname.strip_prefix("short").filter(|r| !r.is_empty()).unwrap_or(&realname).to_string();
        let Some(names) = be.get_names(&realname).cloned() else { return (String::new(), String::new()) };
        if !self.cfg.blx_flag(Some(&secnum), &format!("use{}", lnameopt), Some(&bee), Some(key)) {
            return (String::new(), String::new());
        }
        if let Some(v) = names.opt("labelalphanametemplatename") {
            lantname = v.to_string();
        }
        if let Some(v) = names.opt("useprefix") {
            useprefix = v.to_string();
        }
        let numnames = names.count() as i64;
        let visibility = dl.nld(names.id).map(|n| n.visalpha).unwrap_or(0) as i64;
        let (nr_start, nr_end) = if let Some(nr) = attrs.get("names") {
            let (a, b) = parse_range(nr);
            let start = num(a.as_deref().unwrap_or("1"));
            let end = match b.as_deref() {
                Some("+") => visibility,
                None => numnames,
                Some(e) if num(e) > numnames => numnames,
                Some(e) => num(e),
            };
            (start, end)
        } else {
            (1, visibility)
        };

        type Part = (String, Attrs);
        let mut pre: Vec<Vec<Part>> = Vec::new();
        let mut main: Vec<Vec<Part>> = Vec::new();
        let mut partnames: Vec<Vec<String>> = Vec::new();
        for name in &names.names {
            let nlantname = name.opt("labelalphanametemplatename").map(str::to_string).unwrap_or_else(|| lantname.clone());
            let nuseprefix = name.opt("useprefix").map(str::to_string).unwrap_or_else(|| useprefix.clone());
            let useprefix_on = { let v = self.cfg.map_boolean_tonum("useprefix", &nuseprefix); !v.is_empty() && v != "0" };
            let lnat = self.cfg.labelalphanametemplate.get(&nlantname).cloned().unwrap_or_default();
            let mut preacc = Vec::new();
            let mut mainacc = Vec::new();
            let mut mpns = Vec::new();
            for lnp in &lnat {
                let npn = &lnp.namepart;
                let np = name.namepart(npn);
                if np.is_empty() {
                    continue;
                }
                if lnp.use_.as_deref().is_some_and(|v| !v.is_empty() && v != "0") {
                    let on = npn == "prefix" && useprefix_on;
                    if !on {
                        continue;
                    }
                }
                let mut o = Attrs::new();
                for (k, v) in [("substring_width", &lnp.substring_width), ("substring_side", &lnp.substring_side), ("substring_compound", &lnp.substring_compound)] {
                    if let Some(v) = v {
                        o.insert(k.to_string(), v.clone());
                    }
                }
                let s = self.normalise_label(np);
                if lnp.pre.as_deref().is_some_and(|v| !v.is_empty() && v != "0") {
                    preacc.push((s, o));
                } else {
                    mpns.push(npn.clone());
                    mainacc.push((s, o));
                }
            }
            pre.push(preacc);
            main.push(mainacc);
            partnames.push(mpns);
        }

        let mut acc = String::new();
        let mut i = nr_start - 1;
        while i < nr_end {
            let iu = i.max(0) as usize;
            for (np, npo) in pre.get(iu).cloned().unwrap_or_default() {
                let w = npo.get("substring_width").map(|v| num(v)).unwrap_or(1);
                if attr_true(&npo, "substring_compound") {
                    for p in split_compound(&np, true) {
                        acc.push_str(&gc_substr(p, 0, w));
                    }
                } else {
                    acc.push_str(&gc_substr(&np, 0, w));
                }
            }
            let strings = main.get(iu).cloned().unwrap_or_default();
            let pn = partnames.get(iu).cloned().unwrap_or_default();
            acc.push_str(&self.process_label_attributes(key, dl, &strings, attrs, Some(&realname), Some(&pn), iu));
            if let Some(nsep) = attrs.get("namessep").filter(|v| !v.is_empty() && *v != "0") {
                if i != nr_end - 1 {
                    acc.push_str(nsep);
                }
            }
            i += 1;
        }
        let mut sortacc = acc.clone();
        if !attr_true(attrs, "noalphaothers") && (numnames > nr_end || names.morenames) {
            acc.push_str(alphaothers.as_deref().unwrap_or(""));
            sortacc.push_str(sortalphaothers.as_deref().unwrap_or(""));
        }
        let u = unescape_label(&sortacc);
        (acc, u)
    }

    /// `_process_label_attributes`: apply a label part's width, side,
    /// padding and case attributes to each string and join them.
    #[allow(clippy::too_many_arguments)]
    fn process_label_attributes(&mut self, key: &str, dl: &DataList, fieldstrings: &[(String, Attrs)], la: &Attrs, field: Option<&str>, nameparts: Option<&[String]>, index: usize) -> String {
        let citekeys: Vec<String> = self.section().get_citekeys().to_vec();
        let nindex = citekeys.iter().position(|k| k == key);
        let field_s = field.unwrap_or("");
        let mut lck: Vec<String> = vec![field_s.to_string(), dl.name.clone()];
        lck.extend(nameparts.unwrap_or(&[]).iter().cloned());
        for a in ["substring_width", "substring_width_max", "substring_fixed_threshold"] {
            lck.push(la.get(a).cloned().unwrap_or_default());
        }
        let lcachekey = lck.join("\u{10FFFD}");
        let mut out = String::new();
        for (fs, npo) in fieldstrings {
            let mut field_string = fs.clone();
            if let Some(sw) = la.get("substring_width") {
                if sw.contains('v') && !field_s.is_empty() {
                    if !self.section().labelcache_v.contains_key(&lcachekey) {
                        let c = self.build_vcache(&citekeys, dl, field_s, nameparts, la);
                        self.section_mut().labelcache_v.insert(lcachekey.clone(), Rc::new(c));
                    }
                    let c = Rc::clone(&self.section().labelcache_v[&lcachekey]);
                    field_string = match c.entries.get(&field_string) {
                        Some((data, idx, _)) => {
                            let i = c.globalindices.get(&field_string).copied().or(*idx).unwrap_or(0);
                            data.get(i).cloned().unwrap_or_default()
                        }
                        None => String::new(),
                    };
                } else if sw.contains('l') && !field_s.is_empty() {
                    if !self.section().labelcache_l.contains_key(&lcachekey) {
                        let strings: Vec<Vec<String>> = citekeys
                            .iter()
                            .map(|k| {
                                let Some(be) = self.section().bibentry(k) else { return vec![String::new()] };
                                match (be.get(field_s), nameparts) {
                                    (Some(crate::entry::Value::Names(n)), Some(nps)) => visible_names(n, dl).iter().map(|nm| nps.iter().map(|p| nm.namepart(p)).collect::<String>()).collect(),
                                    (Some(v), _) if v.truthy() => vec![v.as_str().unwrap_or("").to_string()],
                                    _ => vec![String::new()],
                                }
                            })
                            .collect();
                        let c = label_listdisambiguation(&strings);
                        self.section_mut().labelcache_l.insert(lcachekey.clone(), Rc::new(c));
                    }
                    let c = &self.section().labelcache_l[&lcachekey];
                    field_string = nindex.and_then(|n| c.data.get(n)).and_then(|r| r.get(index)).cloned().unwrap_or_default();
                } else {
                    field_string = self.static_width(&field_string, la, npo, nameparts.is_some());
                }
            }
            out.push_str(&field_string);
        }
        let up = attr_true(la, "uppercase");
        let low = attr_true(la, "lowercase");
        if up && !low {
            out = crate::unicode::uc(&out);
        } else if low && !up {
            out = crate::unicode::lc(&out);
        }
        out
    }

    /// The static substring branch of `_process_label_attributes`.
    fn static_width(&self, s: &str, la: &Attrs, npo: &Attrs, is_name: bool) -> String {
        let mut side = la.get("substring_side").filter(|v| !v.is_empty() && *v != "0").cloned().unwrap_or_else(|| "left".into());
        let mut width = la.get("substring_width").filter(|v| !v.is_empty() && *v != "0").map(|v| num(v)).unwrap_or(1);
        if is_name {
            if let Some(w) = npo.get("substring_width").filter(|v| !v.is_empty() && *v != "0") {
                width = num(w);
            }
            if let Some(sd) = npo.get("substring_side").filter(|v| !v.is_empty() && *v != "0") {
                side = sd.clone();
            }
        }
        let offset = if side == "right" { -width } else { 0 };
        let mut st = s.to_string();
        let mut nlwc: Vec<(String, usize)> = Vec::new();
        if !self.cfg.nolabelwidthcount_re.is_empty() {
            let mut relen = 0usize;
            for re in &self.cfg.nolabelwidthcount_re {
                let mut len = 0usize;
                for (start, m) in re.find_iter_chars(&st) {
                    nlwc.push((m.clone(), start.saturating_sub(relen)));
                    len = gc_len(&m);
                }
                relen += len;
            }
            nlwc.reverse();
            for re in &self.cfg.nolabelwidthcount_re {
                st = re.delete_all(&st);
            }
        }
        st = if is_name && attr_true(npo, "substring_compound") {
            split_compound(&st, false).into_iter().map(|p| gc_substr(p, offset, width)).collect()
        } else {
            gc_substr(&st, offset, width)
        };
        if let Some(pc) = la.get("pad_char").filter(|v| !v.is_empty() && *v != "0") {
            let pc = unescape_label(pc);
            let pad_side = la.get("pad_side").filter(|v| !v.is_empty() && *v != "0").cloned().unwrap_or_else(|| "right".into());
            let diff = width - gc_len(&st) as i64;
            if diff > 0 {
                let pad = pc.repeat(diff as usize);
                if pad_side == "right" {
                    st.push_str(&pad);
                } else if pad_side == "left" {
                    st = pad + &st;
                }
            }
            st = escape_label(&st);
        }
        if !nlwc.is_empty() {
            let mut g: Vec<String> = st.graphemes(true).map(str::to_string).collect();
            for (m, pos) in nlwc {
                if pos < g.len() {
                    g.insert(pos, m);
                }
            }
            st = g.concat();
        }
        st
    }

    /// Build the "v" cache for `field` over all citekeys of the section.
    fn build_vcache(&self, citekeys: &[String], dl: &DataList, field: &str, nameparts: Option<&[String]>, la: &Attrs) -> VCache {
        let mut indices: BTreeMap<String, i64> = BTreeMap::new();
        for k in citekeys {
            let Some(be) = self.section().bibentry(k) else { continue };
            let Some(v) = be.get(field).filter(|v| v.truthy()) else { continue };
            match (v, nameparts) {
                (crate::entry::Value::Names(n), Some(nps)) => {
                    for nm in visible_names(n, dl) {
                        let joined: String = nps.iter().map(|p| nm.namepart(p)).collect();
                        indices.insert(self.normalise_label(&joined), nm.index as i64);
                    }
                }
                (v, _) => {
                    indices.insert(v.as_str().unwrap_or("").to_string(), 0);
                }
            }
        }
        let strings: Vec<String> = indices.keys().cloned().collect();
        let maxlen = la
            .get("substring_width_max")
            .filter(|v| !v.is_empty() && *v != "0")
            .map(|v| num(v).max(0) as usize)
            .unwrap_or_else(|| strings.iter().map(|s| gc_len(s)).max().unwrap_or(0));
        let mut substr_cache: HashMap<String, usize> = HashMap::new();
        let mut c = VCache::default();
        for i in 1..=maxlen {
            for s in &strings {
                let sub = gc_substr(s, 0, i as i64);
                let cnt = {
                    let e = substr_cache.entry(sub.clone()).or_insert(0);
                    *e += 1;
                    *e
                };
                let e = c.entries.entry(s.clone()).or_insert_with(|| (Vec::new(), None, 0));
                e.0.push(sub.clone());
                e.2 = indices[s];
                if e.1.is_none() && (cnt == 1 || i == maxlen) {
                    e.1 = Some(gc_len(&sub).saturating_sub(1));
                }
            }
        }
        if la.get("substring_width").is_some_and(|w| w.contains('f')) {
            let thr = la.get("substring_fixed_threshold").map(|v| num(v)).unwrap_or(1);
            let mut is: BTreeMap<i64, BTreeMap<usize, i64>> = BTreeMap::new();
            for (_, idx, ni) in c.entries.values() {
                *is.entry(*ni).or_default().entry(idx.unwrap_or(0)).or_insert(0) += 1;
            }
            let keys: BTreeSet<String> = c.entries.keys().cloned().collect();
            for s in keys {
                for (ind, m) in &is {
                    if indices.get(&s) != Some(ind) {
                        continue;
                    }
                    if let Some(mx) = m.iter().filter(|(_, n)| **n >= thr).map(|(k, _)| *k).max() {
                        c.globalindices.insert(s.clone(), mx);
                    } else {
                        c.globalindices.remove(&s);
                    }
                }
            }
        }
        c
    }
}

/// `first_n_names($dlist->get_visible_alpha($id))`.
fn visible_names<'n>(n: &'n Names, dl: &DataList) -> &'n [crate::entry::Name] {
    n.first_n(dl.nld(n.id).map(|d| d.visalpha).unwrap_or(0))
}

/// `split(/[\s\p{Dash}]+/)` (with `~` too for prefixes), dropping the
/// empty leading field Perl keeps only when the string starts with a
/// separator.
fn split_compound(s: &str, tilde: bool) -> Vec<&str> {
    let is_sep = |c: char| c.is_whitespace() || (tilde && c == '~') || crate::unicode::is_dash(c);
    let mut v: Vec<&str> = s.split(is_sep).collect();
    while v.last().is_some_and(|x| x.is_empty()) {
        v.pop();
    }
    v.retain(|x| !x.is_empty());
    v
}
