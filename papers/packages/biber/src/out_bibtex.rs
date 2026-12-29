//! Biber::Output::bibtex: tool mode's .bib output and
//! `--output-format=bibtex`.

use std::collections::BTreeMap;

use unicode_segmentation::UnicodeSegmentation;

use crate::biber::Biber;
use crate::entry::{Entry, Name, Names, Value};
use crate::tool::TOOL_SECTION;
use crate::unicode::{lc, nfc, uc, ucfirst};

/// `%YEARDIVISIONS` reversed: year division name -> ISO 8601-2 number.
fn yeardivision_num(s: &str) -> Option<u32> {
    const Y: &[&str] = &[
        "spring", "summer", "autumn", "winter", "springN", "summerN", "autumnN", "winterN", "springS", "summerS", "autumnS", "winterS", "Q1", "Q2", "Q3", "Q4", "QD1", "QD2", "QD3", "S1", "S2",
    ];
    Y.iter().position(|y| *y == s).map(|i| i as u32 + 21)
}

/// The grapheme count of a string (`Unicode::GCString->length`).
pub fn gc_len(s: &str) -> usize {
    s.graphemes(true).count()
}

impl Biber<'_> {
    /// The output field casing (`output_fieldcase`).
    pub fn out_case(&self, s: &str) -> String {
        match self.cfg.gets("output_fieldcase") {
            "upper" => uc(s),
            "lower" => lc(s),
            "title" => ucfirst(s),
            _ => s.to_string(),
        }
    }

    /// `$outmap`: a field's output name (after `output_field_replace`).
    fn outmap(&self, f: &str) -> String {
        let ofr = self.cfg.gets("output_field_replace");
        for pair in crate::utils::split_comma(ofr) {
            if let Some((a, b)) = pair.split_once(':') {
                if a == f && !b.is_empty() && !b.contains(':') {
                    return self.out_case(b);
                }
            }
        }
        self.out_case(f)
    }

    /// `xdatarefout`: an XDATA reference with the output markers.
    pub fn xdatarefout(&self, r: &str, implicit: bool) -> String {
        let xdmi = self.cfg.gets("xdatamarker");
        let xdmo = self.cfg.gets("output_xdatamarker");
        let xnsi = self.cfg.gets("xnamesep");
        let xnso = self.cfg.gets("output_xnamesep");
        let xdsi = self.cfg.gets("xdatasep");
        let xdso = self.cfg.gets("output_xdatasep");
        let mut s = r.to_string();
        let pre = format!("{}{}", xdmi, xnsi);
        if implicit {
            if let Some(rest) = s.strip_prefix(&pre) {
                s = rest.to_string();
            }
        } else {
            if s.starts_with(&pre) {
                s = format!("{}{}", xdmo, &s[xdmi.len()..]);
            }
            if !xnsi.is_empty() {
                s = s.replace(xnsi, xnso);
            }
        }
        if !xdsi.is_empty() {
            s = s.replace(xdsi, xdso);
        }
        s
    }

    /// `xdatarefcheck`: the output form of a value that is an XDATA reference.
    pub fn xdatarefcheck(&self, v: &str, implicit: bool) -> Option<String> {
        if v.is_empty() || v == "0" {
            return None;
        }
        let pre = format!("{}{}", self.cfg.gets("xdatamarker"), self.cfg.gets("xnamesep"));
        if v.trim_start_matches(crate::unicode::is_space).starts_with(&pre) {
            return Some(self.xdatarefout(v, implicit));
        }
        None
    }

    /// `name_to_bibtex`.
    fn name_to_bibtex(&self, n: &Name) -> String {
        if let Some(x) = &n.xdata {
            return x.clone();
        }
        let part = |np: &str| -> String {
            let v = n.namepart(np);
            if v.is_empty() || v == "0" {
                return String::new();
            }
            let v = v.replace('~', " ");
            if n.was_stripped(np) { format!("{{{}}}", v) } else { v }
        };
        let mut s = String::new();
        let (p, f, x, g) = (part("prefix"), part("family"), part("suffix"), part("given"));
        if !p.is_empty() {
            s.push_str(&p);
            s.push(' ');
        }
        s.push_str(&f);
        if !x.is_empty() {
            s.push_str(", ");
            s.push_str(&x);
        }
        if !g.is_empty() {
            s.push_str(", ");
            s.push_str(&g);
        }
        s
    }

    /// `name_to_xname`.
    pub fn name_to_xname(&self, n: &Name) -> String {
        let xns = self.cfg.gets("output_xnamesep");
        let mut nps = self.dm.get_constant_value("nameparts");
        nps.sort();
        let mut out = Vec::new();
        for np in nps {
            let v = n.namepart(&np);
            if v.is_empty() || v == "0" {
                continue;
            }
            let v = v.replace('~', " ");
            let v = if n.was_stripped(&np) { format!("{{{}}}", v) } else { v };
            out.push(format!("{}{}{}", np, xns, v));
        }
        if let Some(up) = n.opt("useprefix") {
            out.push(format!("useprefix{}{}", xns, self.cfg.map_boolean_tostring("useprefix", up)));
        }
        if let Some(s) = n.opt("sortingnamekeytemplatename").filter(|s| !s.is_empty() && *s != "0") {
            out.push(format!("sortingnamekeytemplatename{}{}", xns, s));
        }
        out.join(", ")
    }

    fn names_to_bibtex(&self, names: &Names) -> String {
        let resolve = self.cfg.flag("output_resolve_xdata");
        let namesep = self.cfg.gets("output_namesep");
        let mut l: Vec<String> = Vec::new();
        if let Some(up) = names.opt("useprefix") {
            l.push(format!("useprefix={}", self.cfg.map_boolean_tostring("useprefix", up)));
        }
        if let Some(s) = names.opt("sortingnamekeytemplatename").filter(|s| !s.is_empty() && *s != "0") {
            l.push(format!("sortingnamekeytemplatename={}", s));
        }
        for n in &names.names {
            if !resolve {
                if let Some(x) = &n.xdata {
                    l.push(self.xdatarefout(x, false));
                    continue;
                }
            }
            l.push(if self.cfg.flag("output_xname") { self.name_to_xname(n) } else { self.name_to_bibtex(n) });
        }
        let mut s = l.join(&format!(" {} ", namesep));
        if names.morenames {
            s.push_str(&format!(" {} others", namesep));
        }
        s
    }

    /// `construct_annotation`.
    fn construct_annotation(&self, key: &str, field: &str, name: &str) -> String {
        let mut out = Vec::new();
        let get = |scope: &str| self.annotations.get(scope).and_then(|m| m.get(key)).and_then(|m| m.get(field)).and_then(|m| m.get(name));
        let q = |(v, lit): &(String, String)| if lit == "1" { format!("\"{}\"", v) } else { v.clone() };
        if let Some(fa) = get("field").and_then(|m| m.get("")).and_then(|m| m.get("")) {
            out.push(format!("={}", q(fa)));
        }
        if let Some(items) = get("item") {
            for (item, parts) in items {
                if let Some(v) = parts.get("") {
                    out.push(format!("{}={}", item, q(v)));
                }
            }
        }
        if let Some(items) = get("part") {
            for (item, parts) in items {
                for (part, v) in parts {
                    out.push(format!("{}:{}={}", item, part, q(v)));
                }
            }
        }
        out.join(";")
    }

    /// The annotation names of a field of an entry, in any scope.
    fn annotation_names(&self, key: &str, field: &str) -> Vec<String> {
        let mut v: Vec<String> = Vec::new();
        for scope in ["field", "item", "part"] {
            if let Some(m) = self.annotations.get(scope).and_then(|m| m.get(key)).and_then(|m| m.get(field)) {
                for n in m.keys() {
                    if !v.contains(n) {
                        v.push(n.clone());
                    }
                }
            }
        }
        v
    }

    /// `strip_annotation`.
    fn strip_annotation<'s>(&self, f: &'s str) -> &'s str {
        let ann = self.cfg.gets("annotation_marker");
        match (ann.is_empty(), f.find(ann)) {
            (false, Some(p)) => &f[..p],
            _ => f,
        }
    }

    /// `set_output_entry`: one entry as BibTeX.
    fn bibtex_entry(&mut self, mut be: Entry, secnum: &str, used: &mut BTreeMap<String, String>) -> String {
        let key = be.citekey().to_string();
        let bee = be.entrytype().to_string();
        let resolve = self.cfg.flag("output_resolve_xdata");
        let oe = self.cfg.gets("output_encoding").to_string();
        let enc = crate::encoding::find(&oe);
        let set = self.cfg.gets("output_safecharsset").to_string();
        let encodable = |s: &str| enc.is_none_or(|e| crate::encoding::can_encode(e, &nfc(s)));
        let outkey = if encodable(&key) { key.clone() } else { crate::recode::latex_encode(&key, &set, self.version.behaviour().recode) };
        let mut acc = format!("@{}{{{},\n", self.outmap(&bee), outkey);
        let mut a: BTreeMap<String, String> = BTreeMap::new();
        if let Some(Value::List(ids)) = be.get("ids") {
            a.insert(self.outmap("ids"), ids.join(","));
        }
        let h = self.dm.helpers.clone();
        for nf in &h.namelists {
            match be.get(nf) {
                Some(Value::Names(names)) => {
                    if !resolve {
                        if let Some(x) = &names.xdata {
                            a.insert(self.outmap(nf), self.xdatarefout(x, false));
                            continue;
                        }
                    }
                    a.insert(self.outmap(nf), self.names_to_bibtex(names));
                }
                Some(Value::Str(s)) if !s.is_empty() => {
                    a.insert(self.outmap(nf), if resolve { s.clone() } else { self.xdatarefout(s, false) });
                }
                _ => {}
            }
        }
        for lf in h.lists.iter().chain(h.vlists.iter()) {
            if let Some(Value::List(l)) = be.get(lf) {
                let sep = self.cfg.gets("output_listsep");
                let items: Vec<String> = l.iter().map(|i| if resolve { i.clone() } else { self.xdatarefcheck(i, false).unwrap_or_else(|| i.clone()) }).collect();
                a.insert(self.outmap(lf), items.join(&format!(" {} ", sep)));
            }
        }
        let mut eopts = self.cfg.blx_entry_options(secnum, &key);
        eopts.sort();
        let eo: Vec<String> = eopts.iter().map(|o| format!("{}={}", o, self.cfg.blx_str(Some(secnum), o, None, Some(&key)))).collect();
        if !eo.is_empty() {
            a.insert(self.outmap("options"), eo.join(","));
        }
        for df in &h.datefields {
            let d = df.strip_suffix("date").unwrap_or(df).to_string();
            if be.get(&format!("{}year", d)).is_none() {
                continue;
            }
            if d.is_empty() && self.cfg.flag("output_legacy_dates") {
                let year = be.get_str("year").to_string();
                if !year.is_empty() && year != "0" {
                    if !be.truthy("day") && !be.truthy("endyear") {
                        a.insert(self.outmap("year"), year);
                        let m = be.get_str("month").to_string();
                        if !m.is_empty() && m != "0" {
                            let mv = if self.cfg.flag("nostdmacros") {
                                m
                            } else {
                                const M: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
                                m.parse::<usize>().ok().and_then(|i| M.get(i.wrapping_sub(1))).map(|s| s.to_string()).unwrap_or_default()
                            };
                            a.insert(self.outmap("month"), mv);
                        }
                        continue;
                    }
                    self.warn(&format!("Date in entry '{}' has DAY or ENDYEAR, cannot be output in legacy format.", key), None);
                }
            }
            let ds = construct_datetime(&mut be, &d, self.version.behaviour());
            a.insert(self.outmap(&format!("{}date", d)), ds);
        }
        if self.cfg.flag("output_resolve_crossrefs") && be.truthy("crossref") {
            be.del_field("crossref");
        }
        if resolve && be.truthy("xdata") {
            be.del_field("xdata");
        }
        for f in &h.fields {
            if let Some(Value::Str(v)) = be.get(f) {
                if v.is_empty() {
                    continue;
                }
                let v = if resolve { v.clone() } else { self.xdatarefcheck(v, false).unwrap_or_else(|| v.clone()) };
                a.entry(self.outmap(f)).or_insert(v);
            }
        }
        for f in &h.xsv {
            if f == "keywords" {
                continue;
            }
            if let Some(Value::List(l)) = be.get(f) {
                let fl = l.join(",");
                let fl = if resolve { fl.clone() } else { self.xdatarefcheck(&fl, false).unwrap_or(fl) };
                a.entry(self.outmap(f)).or_default().push_str(&fl);
            }
        }
        for f in &h.ranges {
            if let Some(Value::Range(r)) = be.get(f) {
                let rl = construct_range(r);
                let rl = if resolve { rl.clone() } else { self.xdatarefcheck(&rl, false).unwrap_or(rl) };
                a.entry(self.outmap(f)).or_default().push_str(&rl);
            }
        }
        for f in &h.vfields {
            if let Some(Value::Str(v)) = be.get(f) {
                if v.is_empty() || v == "0" {
                    continue;
                }
                let v = if resolve { v.clone() } else { self.xdatarefcheck(v, false).unwrap_or_else(|| v.clone()) };
                a.insert(self.outmap(f), v);
            }
        }
        if let Some(Value::List(k)) = be.get("keywords") {
            let kl = k.join(",");
            let kl = if resolve { kl.clone() } else { self.xdatarefcheck(&kl, false).unwrap_or(kl) };
            a.insert(self.outmap("keywords"), kl);
        }
        let am = format!("{}{}", self.cfg.gets("output_annotation_marker"), self.cfg.gets("output_named_annotation_marker"));
        let fields: Vec<String> = a.keys().cloned().collect();
        for f in fields {
            let lf = lc(&f);
            for n in self.annotation_names(&key, &lf) {
                let v = self.construct_annotation(&key, &lf, &n);
                a.insert(format!("{}{}{}", self.outmap(&f), am, n), v);
            }
        }
        let mut recoded = false;
        let safechars = self.cfg.flag("output_safechars");
        for (f, v) in a.iter_mut() {
            let bf = lc(self.strip_annotation(f));
            let ok = encodable(v);
            if (self.dm.field_is_datatype("verbatim", &bf) || self.dm.field_is_datatype("uri", &bf)) && ok {
                continue;
            }
            if safechars {
                *v = crate::recode::latex_encode(v, &set, self.version.behaviour().recode);
            } else if !ok {
                *v = crate::recode::latex_encode(v, &set, self.version.behaviour().recode);
                recoded = true;
            }
        }
        if recoded {
            self.warn(&format!("The entry '{}' has characters which cannot be encoded in '{}'. Recoding problematic characters into macros.", key, oe), None);
        }
        let max = if self.cfg.flag("output_align") { a.keys().map(|k| gc_len(k)).max() } else { None };
        let classes = |c: &str| -> &Vec<String> {
            match c {
                "names" => &h.namelists,
                "lists" => &h.lists,
                _ => &h.datefields,
            }
        };
        let order = self.cfg.gets("output_field_order").to_string();
        for field in crate::utils::split_comma(&order) {
            if field == "names" || field == "lists" || field == "dates" {
                let done: Vec<String> = a.keys().filter(|k| classes(&field).iter().any(|c| crate::unicode::fc(c) == crate::unicode::fc(self.strip_annotation(k)))).cloned().collect();
                for k in done {
                    let v = a.remove(&k).unwrap_or_default();
                    acc.push_str(&self.bibfield(&k, &v, max, used));
                }
            } else if let Some(v) = a.remove(&self.outmap(&field)) {
                let k = self.outmap(&field);
                acc.push_str(&self.bibfield(&k, &v, max, used));
            }
        }
        for (k, v) in std::mem::take(&mut a) {
            acc.push_str(&self.bibfield(&k, &v, max, used));
        }
        acc.push_str("}\n\n");
        acc
    }

    /// `bibfield`: one `FIELD = {value},` line (a bare macro name when the
    /// value is a macro's text).
    fn bibfield(&self, field: &str, value: &str, max: Option<usize>, used: &mut BTreeMap<String, String>) -> String {
        let ind = self.cfg.gets("output_indent");
        let (ichar, inum) = match ind.strip_suffix('t') {
            Some(n) => ("\t", n),
            None => (" ", ind),
        };
        let inum: usize = inum.parse().unwrap_or(0);
        let mut acc = ichar.repeat(inum);
        acc.push_str(field);
        if let Some(m) = max.filter(|m| *m > 0) {
            acc.push_str(&" ".repeat(m.saturating_sub(gc_len(field))));
        }
        acc.push_str(" = ");
        let mut value = value.to_string();
        if let Some(m) = self.rstrings.get(&value).filter(|m| !m.is_empty() && *m != "0") {
            used.insert(m.clone(), value.clone());
            value = self.out_case(m);
        }
        if self.macros.length(&value) > 0 {
            acc.push_str(&format!("{},\n", value));
        } else {
            acc.push_str(&format!("{{{}}},\n", value));
        }
        acc
    }

    /// The whole .bib output of the pseudo-section (`output`).
    pub fn bibtex_text(&mut self) -> String {
        let Some(si) = self.sections.iter().position(|s| s.number == TOOL_SECTION) else { return String::new() };
        let tool = self.cfg.flag("tool");
        let mut used: BTreeMap<String, String> = BTreeMap::new();
        let mut entries: crate::fxhash::HashMap<String, String> = Default::default();
        let keys: Vec<String> = self.sections[si].get_citekeys().to_vec();
        for k in &keys {
            let Some(be) = self.sections[si].bibentry(k).cloned() else {
                self.error_nodie(&format!("Cannot find entry with key '{}' to output", k));
                continue;
            };
            let t = self.bibtex_entry(be, TOOL_SECTION, &mut used);
            entries.insert(k.clone(), t);
        }
        // preambles (`create_output_misc`)
        let mut out = String::new();
        let fcase = self.cfg.gets("output_fieldcase");
        let pname = match fcase {
            "upper" => "PREAMBLE",
            "title" => "Preamble",
            _ => "preamble",
        };
        let oe = self.cfg.gets("output_encoding").to_string();
        let enc = crate::encoding::find(&oe);
        let set = self.cfg.gets("output_safecharsset").to_string();
        for p in &self.preamble {
            let ok = enc.is_none_or(|e| crate::encoding::can_encode(e, &nfc(p)));
            let o = if self.cfg.flag("output_safechars") || !ok { crate::recode::latex_encode(p, &set, self.version.behaviour().recode) } else { p.clone() };
            out.push_str(&format!("@{}{{{{{}}}}}\n\n", pname, o));
        }
        if tool {
            let mut macros: Vec<String> = Vec::new();
            if !self.cfg.flag("output_no_macrodefs") {
                let mut names: Vec<String> = self.rstrings.values().cloned().collect();
                names.sort();
                names.dedup();
                for m in names {
                    if !self.cfg.flag("output_all_macrodefs") && !used.contains_key(&m) {
                        continue;
                    }
                    let text = self.macros.get(&m).unwrap_or("").to_string();
                    macros.push(format!("@{}{{{} = \"{}\"}}\n", self.out_case("string"), self.out_case(&m), text));
                }
            }
            if !macros.is_empty() {
                macros.sort();
                for m in macros {
                    out.push_str(&m);
                }
                out.push('\n');
            }
        }
        let list_keys: Vec<String> = self.datalists.iter().find(|d| d.section == TOOL_SECTION).map(|d| d.keys.clone()).unwrap_or_default();
        for k in list_keys {
            if let Some(t) = entries.get(&k) {
                out.push_str(t);
            }
        }
        if tool {
            for c in &self.comments {
                out.push_str(&format!("@{}{{{}}}\n", self.out_case("comment"), c));
            }
        }
        out
    }
}

/// `construct_range`.
fn construct_range(r: &[(String, Option<String>)]) -> String {
    r.iter().map(|(s, e)| match e {
        Some(e) => format!("{}--{}", s, e),
        None => s.clone(),
    }).collect::<Vec<_>>().join(",")
}

/// `construct_datetime`: an ISO 8601-2 date from an entry's date parts,
/// deleting the parts it uses.
fn construct_datetime(be: &mut Entry, d: &str, b: &crate::version::Behaviour) -> String {
    let f = |s: &str| format!("{}{}", d, s);
    let gets = |be: &Entry, s: &str| -> Option<String> { be.get(&f(s)).and_then(Value::as_str).map(str::to_string) };
    let truthy = |be: &Entry, s: &str| be.truthy(&f(s));
    let mut out = String::new();
    let (mut oy, mut om, mut oem, mut od): (Option<String>, Option<String>, Option<String>, Option<String>) = (None, None, None, None);
    if let Some(u) = gets(be, "dateunspecified").filter(|s| !s.is_empty() && s != "0") {
        let y = gets(be, "year").unwrap_or_default();
        match u.as_str() {
            "yearindecade" => {
                if y.len() >= 2 && y.chars().all(|c| c.is_ascii_digit()) {
                    oy = Some(format!("{}X", &y[..y.len() - 1]));
                }
                be.del_field(&f("endyear"));
            }
            "yearincentury" => {
                if y.len() >= 3 && y.chars().all(|c| c.is_ascii_digit()) {
                    oy = Some(format!("{}XX", &y[..y.len() - 2]));
                }
                be.del_field(&f("endyear"));
            }
            "monthinyear" => {
                om = Some("XX".into());
                be.del_field(&f("endyear"));
                be.del_field(&f("endmonth"));
            }
            "dayinmonth" => {
                od = Some("XX".into());
                for p in ["endyear", "endmonth", "endday"] {
                    be.del_field(&f(p));
                }
            }
            "dayinyear" => {
                om = Some("XX".into());
                od = Some("XX".into());
                for p in ["endyear", "endmonth", "endday"] {
                    be.del_field(&f(p));
                }
            }
            _ => {}
        }
    }
    // Before 2.24 the table has "WinterS" for "winterS"; before 2.17 it
    // has the four seasons, in `season` fields.
    let (yd, eyd) = if b.season_dateparts { ("season", "endseason") } else { ("yeardivision", "endyeardivision") };
    let num = |s: &str| yeardivision_num(s).filter(|n| (b.yeardivision_fixes || *n != 32) && (!b.season_dateparts || *n <= 24)).map(|n| n.to_string());
    if let Some(s) = gets(be, yd).filter(|s| !s.is_empty() && s != "0") {
        om = if b.yeardivision_fixes { Some(num(&s).unwrap_or_default()) } else { num(&s) };
        be.del_field(&f(yd));
    }
    if let Some(s) = gets(be, eyd).filter(|s| !s.is_empty() && s != "0") {
        oem = if b.yeardivision_fixes { Some(num(&s).unwrap_or_default()) } else { num(&s) };
        be.del_field(&f(eyd));
    }
    let pad = |s: &str| if !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()) { format!("{:02}", s.parse::<u64>().unwrap_or(0)) } else { s.to_string() };
    let ypad = |s: &str| {
        let (neg, digits) = match s.strip_prefix('-') {
            Some(r) => ("-", r),
            None => ("", s),
        };
        if (1..=3).contains(&digits.len()) && digits.chars().all(|c| c.is_ascii_digit()) { format!("{}{:04}", neg, digits.parse::<u64>().unwrap_or(0)) } else { s.to_string() }
    };
    let num2 = |be: &Entry, s: &str| format!("{:02}", crate::utils::perl_num(&gets(be, s).unwrap_or_default()) as i64);
    let sy = oy.or_else(|| gets(be, "year"));
    let Some(sy) = sy else { return out };
    out.push_str(&if sy.is_empty() && !truthy(be, "dateunknown") { "..".to_string() } else { ypad(&sy) });
    be.del_field(&f("year"));
    if let Some(sm) = om.or_else(|| gets(be, "month")) {
        out.push('-');
        out.push_str(&pad(&sm));
        be.del_field(&f("month"));
    }
    if let Some(sd) = od.or_else(|| gets(be, "day")) {
        out.push('-');
        out.push_str(&pad(&sd));
        be.del_field(&f("day"));
    }
    if truthy(be, "dateuncertain") && truthy(be, "dateapproximate") {
        out.push('%');
    } else {
        if truthy(be, "dateuncertain") {
            out.push('?');
        }
        if truthy(be, "dateapproximate") {
            out.push('~');
        }
    }
    if gets(be, "hour").is_some() {
        out.push_str(&format!("T{}:{}:{}", num2(be, "hour"), num2(be, "minute"), num2(be, "second")));
        for p in ["hour", "minute", "second"] {
            be.del_field(&f(p));
        }
    }
    if let Some(tz) = gets(be, "timezone").filter(|s| !s.is_empty() && s != "0") {
        out.push_str(&replace_tzminsep(&tz));
        be.del_field(&f("timezone"));
    }
    if be.exists(&f("endyear")) {
        out.push('/');
    }
    let ey = gets(be, "endyear");
    match ey {
        Some(ey) if !ey.is_empty() => {
            out.push_str(&ypad(&ey));
            be.del_field(&f("endyear"));
            if let Some(em) = oem.or_else(|| gets(be, "endmonth")) {
                out.push('-');
                out.push_str(&pad(&em));
                be.del_field(&f("endmonth"));
            }
            if let Some(ed) = gets(be, "endday") {
                out.push('-');
                out.push_str(&pad(&ed));
                be.del_field(&f("endday"));
            }
            if truthy(be, "enddateuncertain") && truthy(be, "enddateapproximate") {
                out.push('%');
            } else {
                if truthy(be, "enddateuncertain") {
                    out.push('?');
                }
                if truthy(be, "enddateapproximate") {
                    out.push('~');
                }
            }
            if gets(be, "endhour").is_some() {
                out.push_str(&format!("T{}:{}:{}", num2(be, "endhour"), num2(be, "endminute"), num2(be, "endsecond")));
                for p in ["endhour", "endminute", "endsecond"] {
                    be.del_field(&f(p));
                }
            }
            if let Some(tz) = gets(be, "endtimezone").filter(|s| !s.is_empty() && s != "0") {
                out.push_str(&replace_tzminsep(&tz));
                be.del_field(&f("endtimezone"));
            }
        }
        Some(_) if !truthy(be, "enddateunknown") => out.push_str(".."),
        _ => {}
    }
    out
}

/// `s/\\bibtzminsep\s+/:/` (first occurrence).
fn replace_tzminsep(tz: &str) -> String {
    if let Some(p) = tz.find("\\bibtzminsep") {
        let rest = &tz[p + "\\bibtzminsep".len()..];
        let t = rest.trim_start_matches(crate::unicode::is_space);
        if t.len() < rest.len() {
            return format!("{}:{}", &tz[..p], t);
        }
    }
    tz.to_string()
}
