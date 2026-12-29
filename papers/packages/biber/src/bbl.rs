//! Biber::Output::bbl: the per-entry .bbl templates (`set_output_entry`),
//! their instantiation per list (`instantiate_entry` of Biber::DataList)
//! and the file (`output`).

use crate::biber::Biber;
use crate::entry::{Entry, Name, Value};
use crate::section::DataList;
use crate::unicode::nfc;

fn truthy(s: &str) -> bool {
    !s.is_empty() && s != "0"
}

/// `URI->new($s)->as_string`: see [`crate::uri::uri_as_string`].
pub fn uri_escape(s: &str) -> String {
    crate::uri::uri_as_string(s)
}

/// `(?<!\\)(\#|\&|\%)` -> escaped.
fn escape_specials(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    let mut prev: Option<char> = None;
    for c in s.chars() {
        if matches!(c, '#' | '&' | '%') && prev != Some('\\') {
            out.push('\\');
        }
        out.push(c);
        prev = Some(c);
    }
    out
}

impl Biber<'_> {
    /// `name_to_bbl`.
    fn name_to_bbl(&self, n: &Name, un: &str) -> String {
        let mut pno: Vec<String> = Vec::new();
        let mut strs: Vec<String> = Vec::new();
        let nid = n.id;
        for np in self.dm.get_constant_value("nameparts") {
            let p = n.namepart(&np);
            if !truthy(p) {
                continue;
            }
            let npc = if n.was_stripped(&np) { format!("{{{}}}", p) } else { crate::utils::join_name(p) };
            let inits = n.initials(&np);
            let npci = format!("{}\\bibinitperiod", inits.join("\\bibinitperiod\\bibinitdelim "));
            let npci: String = npci.chars().map(|c| if crate::utils::is_dash(c) { "\\bibinithyphendelim ".to_string() } else { c.to_string() }).collect();
            strs.push(format!("           {}={{{}}}", np, npc));
            strs.push(format!("           {}i={{{}}}", np, npci));
            if un != "false" {
                strs.push(format!("           <BDS>UNP-{}-{}</BDS>", np, nid));
            }
        }
        if un != "false" {
            pno.push(format!("<BDS>UNS-{}</BDS>", nid));
            pno.push(format!("<BDS>UNP-{}</BDS>", nid));
        }
        if let Some(opts) = self.cfg.scopes.scopeopt.get("NAME") {
            for (no, so) in opts {
                if let Some(v) = n.opt(no) {
                    if so.backendout {
                        pno.push(format!("{}={}", no, self.cfg.map_boolean_tostring(no, v)));
                    }
                }
            }
        }
        pno.push(format!("<BDS>{}-PERNAMEHASH</BDS>", nid));
        format!("        {{{{{}}}{{%\n{}}}}}%\n", pno.join(","), strs.join(",\n"))
    }

    fn printfield(&self, be: &Entry, field: &str, val: &str) -> String {
        let outfield = self.dm.get_outcase(field).unwrap_or(field).to_string();
        if val.is_empty() && !self.dm.field_is_nullok(field) {
            return String::new();
        }
        let lf = crate::unicode::lc(field);
        let ftype = if lf == "crossref" || lf == "xref" { "strng" } else { "field" };
        let mut s = val.to_string();
        if let Some(pre) = field.strip_suffix("year") {
            if !pre.ends_with("end") || true {
                // m/^(.*)(?!end)year$/ always matches a field ending in "year"
                let y = be.get_str(&format!("{}year", pre)).to_string();
                if truthy(&y) && crate::utils::looks_like_number(&y) {
                    s = crate::utils::perl_num_str(crate::utils::perl_num(&y).abs());
                }
            }
        }
        if ftype != "strng" && be.get_str("datatype") != "bibtex" {
            s = escape_specials(&s);
        }
        format!("      \\{}{{{}}}{{{}}}\n", ftype, outfield, s)
    }

    /// `filter_entry_options`.
    fn filter_entry_options(&self, key: &str) -> Vec<String> {
        let secnum = self.cur_secnum();
        let mut opts = self.cfg.blx_entry_options(&secnum, key);
        opts.sort();
        let mut out = Vec::new();
        for o in opts {
            let v = self.cfg.get_blx(Some(&secnum), &o, None, Some(key)).and_then(|v| v.as_str()).unwrap_or("").to_string();
            let out_ok = self.cfg.scopes.scopeopt.get("ENTRY").and_then(|m| m.get(&o)).is_some_and(|s| s.backendout);
            let v = self.cfg.map_boolean_tostring(&o, &v);
            if out_ok {
                out.push(if truthy(&v) { format!("{}={}", o, v) } else { o.clone() });
            }
        }
        out
    }

    /// `set_output_entry`: the entry's template, or None for skipped types.
    fn output_entry(&self, be: &Entry) -> Option<String> {
        let bee = be.entrytype().to_string();
        let outtype = self.dm.get_outcase(&bee).unwrap_or(&bee).to_string();
        let key = be.citekey().to_string();
        let mut un = self.bo("uniquename", &bee, &key);
        let mut ul = self.bo("uniquelist", &bee, &key);
        let lni = be.labelname_info.clone();
        if let Some(nl) = lni.as_ref().and_then(|l| be.get_names(l)) {
            if let Some(v) = nl.opt("uniquelist").filter(|v| truthy(v)) {
                ul = v.to_string();
            }
            if let Some(v) = nl.opt("uniquename").filter(|v| truthy(v)) {
                un = v.to_string();
            }
        }
        if self.dm.entrytype_is_skipout(&bee) {
            return None;
        }
        let kc = self.section().get_citecount(&key);
        let mut acc = if self.version.behaviour().bbl_citecount {
            format!("    \\entry{{{}}}{{{}}}{{{}}}{{{}}}\n", key, outtype, self.filter_entry_options(&key).join(","), if kc == -1 { String::new() } else { kc.to_string() })
        } else {
            format!("    \\entry{{{}}}{{{}}}{{{}}}\n", key, outtype, self.filter_entry_options(&key).join(","))
        };
        let labelalpha = self.cfg.blx_flag(None, "labelalpha", Some(&bee), Some(&key));
        if bee == "set" {
            acc.push_str("      <BDS>ENTRYSET</BDS>\n");
            if labelalpha {
                acc.push_str("      <BDS>LABELALPHA</BDS>\n      <BDS>EXTRAALPHA</BDS>\n");
            }
            acc.push_str("      <BDS>SORTINIT</BDS>\n      <BDS>SORTINITHASH</BDS>\n      <BDS>LABELPREFIX</BDS>\n");
            let fields: &[&str] = if self.version.behaviour().set_shorthand { &["label", "annotation", "shorthand"] } else { &["label", "annotation"] };
            for f in fields {
                let v = be.get_str(f);
                if truthy(v) {
                    acc.push_str(&format!("      \\field{{{}}}{{{}}}\n", f, v));
                }
            }
            if let Some(k) = be.get_list("keywords").filter(|_| self.version.behaviour().set_keywords) {
                acc.push_str(&format!("      \\keyw{{{}}}\n", k.join(",")));
            }
            acc.push_str("    \\endentry\n");
            return Some(acc);
        }
        if let Some(es) = be.get_list("entryset") {
            acc.push_str(&format!("      \\inset{{{}}}\n", es.join(",")));
        }
        let dmh = &self.dm.helpers;
        for nf in &dmh.namelists {
            let Some(names) = be.get_names(nf) else { continue };
            let nlid = names.id;
            let is_ln = lni.as_deref() == Some(nf.as_str());
            if names.morenames {
                acc.push_str(&format!("      \\true{{more{}}}\n", nf));
                if is_ln {
                    acc.push_str("      \\true{morelabelname}\n");
                }
            }
            if is_ln {
                if let Some(v) = names.opt("uniquename") {
                    un = v.to_string();
                }
            }
            let mut nfv = String::new();
            if is_ln {
                let mut plo = Vec::new();
                if ul != "false" {
                    plo.push(format!("<BDS>UL-{}</BDS>", nlid));
                }
                if let Some(opts) = self.cfg.scopes.scopeopt.get("NAMELIST") {
                    for (o, so) in opts {
                        if let Some(v) = names.opt(o) {
                            if so.backendout {
                                plo.push(format!("{}={}", o, self.cfg.map_boolean_tostring(o, v)));
                            }
                        }
                    }
                }
                nfv = plo.join(",");
            }
            acc.push_str(&format!("      \\name{{{}}}{{{}}}{{{}}}{{%\n", nf, names.count(), nfv));
            for n in &names.names {
                acc.push_str(&self.name_to_bbl(n, &un));
            }
            acc.push_str("      }\n");
        }
        let others = self.cfg.gets("others_string").to_string();
        for lf in &dmh.lists {
            let Some(l) = be.get_list(lf) else { continue };
            let mut l = l.clone();
            if l.last().is_some_and(|x| crate::unicode::lc(x) == others) {
                acc.push_str(&format!("      \\true{{more{}}}\n", lf));
                l.pop();
            }
            acc.push_str(&format!("      \\list{{{}}}{{{}}}{{%\n", lf, l.len()));
            for f in &l {
                acc.push_str(&format!("        {{{}}}%\n", f));
            }
            acc.push_str("      }\n");
        }
        acc.push_str("      <BDS>NAMEHASH</BDS>\n      <BDS>FULLHASH</BDS>\n      <BDS>FULLHASHRAW</BDS>\n      <BDS>BIBNAMEHASH</BDS>\n");
        for nf in &dmh.namelists {
            if be.get(nf).is_none() {
                continue;
            }
            acc.push_str(&format!("      <BDS>{0}BIBNAMEHASH</BDS>\n      <BDS>{0}NAMEHASH</BDS>\n      <BDS>{0}FULLHASH</BDS>\n      <BDS>{0}FULLHASHRAW</BDS>\n", nf));
        }
        if lni.is_some() {
            acc.push_str("      <BDS>EXTRANAME</BDS>\n");
        }
        if labelalpha {
            acc.push_str("      <BDS>LABELALPHA</BDS>\n");
        }
        acc.push_str("      <BDS>SORTINIT</BDS>\n      <BDS>SORTINITHASH</BDS>\n");
        if self.cfg.blx_flag(None, "labeldateparts", Some(&bee), Some(&key)) {
            acc.push_str("      <BDS>EXTRADATE</BDS>\n");
            let eds = be.get_str("extradatescope");
            if truthy(eds) {
                acc.push_str(&format!("      \\field{{extradatescope}}{{{}}}\n", eds));
            }
            if be.exists("labeldatesource") {
                acc.push_str(&format!("      \\field{{labeldatesource}}{{{}}}\n", be.get_str("labeldatesource")));
            }
        }
        if !be.truthy("shorthand") {
            acc.push_str("      <BDS>LABELPREFIX</BDS>\n");
        }
        if self.cfg.blx_flag(None, "labeltitle", Some(&bee), Some(&key)) {
            acc.push_str("      <BDS>EXTRATITLE</BDS>\n");
        }
        if self.cfg.blx_flag(None, "labeltitleyear", Some(&bee), Some(&key)) {
            acc.push_str("      <BDS>EXTRATITLEYEAR</BDS>\n");
        }
        if labelalpha {
            acc.push_str("      <BDS>EXTRAALPHA</BDS>\n");
        }
        if be.get("crossrefsource").is_some() {
            acc.push_str("      \\true{crossrefsource}\n");
        }
        if be.get("xrefsource").is_some() {
            acc.push_str("      \\true{xrefsource}\n");
        }
        acc.push_str("      <BDS>SINGLETITLE</BDS>\n      <BDS>UNIQUETITLE</BDS>\n      <BDS>UNIQUEBARETITLE</BDS>\n      <BDS>UNIQUEWORK</BDS>\n      <BDS>UNIQUEPRIMARYAUTHOR</BDS>\n");
        if let Some(l) = &lni {
            acc.push_str(&format!("      \\field{{labelnamesource}}{{{}}}\n", l));
        }
        if let Some(l) = &be.labeltitle_info {
            acc.push_str(&format!("      \\field{{labeltitlesource}}{{{}}}\n", l));
        }
        let ck = be.get_str("clonesourcekey");
        if truthy(ck) {
            acc.push_str(&format!("      \\field{{clonesourcekey}}{{{}}}\n", ck));
        }
        let sec = self.section();
        for f in &dmh.fields {
            let v = be.get(f).and_then(Value::as_str);
            let has = v.is_some_and(|s| !s.is_empty()) || (self.dm.field_is_nullok(f) && be.exists(f));
            if !has {
                continue;
            }
            if bee != "set" {
                if f == "crossref" && !sec.has_citekey(be.get_str("crossref")) {
                    continue;
                }
                if f == "xref" && !sec.has_citekey(be.get_str("xref")) {
                    continue;
                }
            }
            acc.push_str(&self.printfield(be, f, v.unwrap_or("")));
        }
        for df in &dmh.datefields {
            let d = df.strip_suffix("date").unwrap_or(df);
            let us = be.get_str(&format!("{}dateunspecified", d));
            if truthy(us) {
                acc.push_str(&format!("      \\field{{{}dateunspecified}}{{{}}}\n", d, us));
            }
            for (src, out) in [
                ("datejulian", "datejulian"),
                ("enddatejulian", "enddatejulian"),
                ("dateapproximate", "datecirca"),
                ("enddateapproximate", "enddatecirca"),
                ("dateuncertain", "dateuncertain"),
                ("enddateuncertain", "enddateuncertain"),
                ("dateunknown", "dateunknown"),
                ("enddateunknown", "enddateunknown"),
            ] {
                if be.truthy(&format!("{}{}", d, src)) {
                    acc.push_str(&format!("      \\true{{{}{}}}\n", d, out));
                }
            }
            if be.exists(&format!("{}endyear", d)) {
                let era = be.get_str(&format!("{}endera", d));
                if truthy(era) {
                    acc.push_str(&format!("      \\field{{{}enddateera}}{{{}}}\n", d, era));
                }
            }
            if be.exists(&format!("{}year", d)) {
                if !be.truthy(&format!("{}datesplit", d)) {
                    continue;
                }
                let era = be.get_str(&format!("{}era", d));
                if truthy(era) {
                    acc.push_str(&format!("      \\field{{{}dateera}}{{{}}}\n", d, era));
                }
            }
        }
        for f in &dmh.xsv {
            if f == "keywords" {
                continue;
            }
            if let Some(l) = be.get_list(f).filter(|l| !l.is_empty() || true) {
                acc.push_str(&self.printfield(be, f, &l.join(",")));
            }
        }
        if be.truthy("nocite") {
            acc.push_str("      \\true{nocite}\n");
        }
        for rf in &dmh.ranges {
            let Some(Value::Range(r)) = be.get(rf) else { continue };
            let pr: Vec<String> = r
                .iter()
                .map(|(s, e)| match e {
                    Some(e) => format!("{}\\bibrangedash{}", s, if truthy(e) { format!(" {}", e) } else { String::new() }),
                    None => s.clone(),
                })
                .collect();
            acc.push_str(&format!("      \\field{{{}}}{{{}}}\n", rf, pr.join("\\bibrangessep ")));
            acc.push_str(&format!("      \\range{{{}}}{{{}}}\n", rf, crate::utils::rangelen(r, self.version.behaviour().legacy_ranges)));
        }
        for vf in &dmh.vfields {
            let v = be.get_str(vf);
            if !truthy(v) {
                continue;
            }
            let mut v = v.to_string();
            let uri = if self.version.behaviour().uri_by_datatype { self.dm.get_datatype(vf) == Some("uri") } else { vf == "url" };
            if uri {
                acc.push_str(&format!("      \\verb{{{}raw}}\n      \\verb {}\n      \\endverb\n", vf, v));
                v = uri_escape(&nfc(&v));
            }
            acc.push_str(&format!("      \\verb{{{}}}\n      \\verb {}\n      \\endverb\n", vf, v));
        }
        for vl in &dmh.vlists {
            let Some(l) = be.get_list(vl) else { continue };
            let mut l = l.clone();
            if l.last().is_some_and(|x| crate::unicode::lc(x) == others) {
                acc.push_str(&format!("      \\true{{more{}}}\n", vl));
                l.pop();
            }
            let by_type = self.version.behaviour().uri_by_datatype;
            let uri = if by_type { self.dm.get_datatype(vl) == Some("uri") } else { vl == "urls" };
            if uri && by_type {
                acc.push_str(&format!("      \\lverb{{{}raw}}{{{}}}\n", vl, l.len()));
                for f in &l {
                    acc.push_str(&format!("      \\lverb {}\n", f));
                }
                acc.push_str("      \\endlverb\n");
            }
            acc.push_str(&format!("      \\lverb{{{}}}{{{}}}\n", vl, l.len()));
            for f in &l {
                let f = if uri { uri_escape(&nfc(f)) } else { f.clone() };
                acc.push_str(&format!("      \\lverb {}\n", f));
            }
            acc.push_str("      \\endlverb\n");
        }
        if let Some(k) = be.get_list("keywords") {
            acc.push_str(&format!("      \\keyw{{{}}}\n", k.join(",")));
        }
        for scope in ["field", "item", "part"] {
            let Some(m) = self.annotations.get(scope).and_then(|m| m.get(&key)) else { continue };
            for (f, names) in m {
                for (n, counts) in names {
                    for (c, parts) in counts {
                        for (p, (v, l)) in parts {
                            let line = match scope {
                                "field" => format!("      \\annotation{{field}}{{{}}}{{{}}}{{}}{{}}{{{}}}{{{}}}\n", f, n, l, v),
                                "item" => format!("      \\annotation{{item}}{{{}}}{{{}}}{{{}}}{{}}{{{}}}{{{}}}\n", f, n, c, l, v),
                                _ => format!("      \\annotation{{part}}{{{}}}{{{}}}{{{}}}{{{}}}{{{}}}{{{}}}\n", f, n, c, p, l, v),
                            };
                            acc.push_str(&line);
                        }
                    }
                }
            }
        }
        for w in &be.warnings {
            acc.push_str(&format!("      \\warn{{\\item {}}}\n", w));
        }
        acc.push_str("    \\endentry\n");
        Some(acc)
    }

    /// `create_output_section`.
    pub fn create_output_section(&mut self) {
        let secnum = self.cur_secnum();
        let mut entries = crate::fxhash::HashMap::default();
        for k in self.section().get_citekeys() {
            if let Some(be) = self.section().bibentry(k) {
                if let Some(s) = self.output_entry(be) {
                    entries.insert(k.clone(), s);
                }
            }
        }
        self.out_entries.insert(secnum.clone(), entries);
        let missing: std::collections::BTreeMap<String, String> = self.section().undef_citekeys.iter().map(|k| (k.clone(), format!("  \\missing{{{}}}\n", k))).collect();
        self.out_missing.insert(secnum.clone(), missing);
        let aliases: std::collections::BTreeMap<String, String> = self.section().citekey_alias.iter().map(|(a, k)| (a.clone(), format!("  \\keyalias{{{}}}{{{}}}\n", a, k))).collect();
        self.out_aliases.insert(secnum, aliases);
    }

    /// `instantiate_entry` for the bbl format.
    fn instantiate_entry(&self, sec: &crate::section::Section, dl: &DataList, tmpl: &str, key: &str) -> String {
        let Some(be) = sec.bibentry(key) else { return String::new() };
        let mut s = tmpl.to_string();
        let rep = |s: &mut String, from: &str, to: &str| {
            if s.contains(from) {
                *s = s.replace(from, to);
            }
        };
        if let Some(es) = dl.state.entrysets.get(key) {
            rep(&mut s, "<BDS>ENTRYSET</BDS>", &format!("\\set{{{}}}", es.join(",")));
        }
        for (f, t) in [("uniqueprimaryauthor", "UNIQUEPRIMARYAUTHOR"), ("uniquework", "UNIQUEWORK"), ("uniquebaretitle", "UNIQUEBARETITLE"), ("uniquetitle", "UNIQUETITLE")] {
            if dl.get_entryfield(key, f).is_some_and(truthy) {
                rep(&mut s, &format!("<BDS>{}</BDS>", t), &format!("\\true{{{}}}", f));
            }
        }
        if let Some(e) = dl.state.extraalphadata.get(key).filter(|v| **v != 0) {
            rep(&mut s, "<BDS>EXTRAALPHA</BDS>", &format!("\\field{{extraalpha}}{{{}}}", e));
        }
        if let Some(e) = dl.state.labelalphadata.get(key).filter(|v| truthy(v)) {
            rep(&mut s, "<BDS>LABELALPHA</BDS>", &format!("\\field{{labelalpha}}{{{}}}", e));
        }
        let dmh = &self.dm.helpers;
        for nf in &dmh.namelists {
            let Some(nl) = be.get_names(nf) else { continue };
            let nlid = nl.id;
            match dl.get_uniquelist(nlid) {
                Some(u) => rep(&mut s, &format!("<BDS>UL-{}</BDS>", nlid), &format!("ul={}", u)),
                None => {
                    rep(&mut s, &format!("<BDS>UL-{}</BDS>,", nlid), "");
                    rep(&mut s, &format!("<BDS>UL-{}</BDS>", nlid), "");
                }
            }
        }
        for nf in &dmh.namelists {
            let Some(nl) = be.get_names(nf) else { continue };
            let nlid = nl.id;
            for n in &nl.names {
                let nid = n.id;
                if let Some(us) = dl.get_unsummary(nlid, nid) {
                    rep(&mut s, &format!("<BDS>UNS-{}</BDS>", nid), &format!("un={}", us));
                    rep(&mut s, &format!("<BDS>UNP-{}</BDS>", nid), &format!("uniquepart={}", dl.get_unpart(nlid, nid).unwrap_or_default()));
                    for np in n.nameparts() {
                        if dl.is_unbasepart(nlid, nid, &np) {
                            remove_comma_ws_tag(&mut s, &format!("<BDS>UNP-{}-{}</BDS>", np, nid));
                        } else {
                            let v = dl.nd(nlid, nid).and_then(|d| d.unparts.get(&np)).map(|v| v.to_string()).unwrap_or_default();
                            rep(&mut s, &format!("<BDS>UNP-{}-{}</BDS>", np, nid), &format!("{}un={}", np, v));
                        }
                    }
                } else {
                    for t in ["UNS", "UNP"] {
                        rep(&mut s, &format!("<BDS>{}-{}</BDS>,", t, nid), "");
                        rep(&mut s, &format!("<BDS>{}-{}</BDS>", t, nid), "");
                    }
                    for np in n.nameparts() {
                        remove_comma_ws_tag(&mut s, &format!("<BDS>UNP-{}-{}</BDS>", np, nid));
                    }
                }
            }
        }
        if let Some(e) = dl.state.extratitleyeardata.get(key).filter(|v| **v != 0) {
            rep(&mut s, "<BDS>EXTRATITLEYEAR</BDS>", &format!("\\field{{extratitleyear}}{{{}}}", e));
        }
        if let Some(e) = dl.state.extratitledata.get(key).filter(|v| **v != 0) {
            rep(&mut s, "<BDS>EXTRATITLE</BDS>", &format!("\\field{{extratitle}}{{{}}}", e));
        }
        for nf in &dmh.namelists {
            for (suf, tag) in [("bibnamehash", "BIBNAMEHASH"), ("namehash", "NAMEHASH"), ("fullhash", "FULLHASH"), ("fullhashraw", "FULLHASHRAW")] {
                if let Some(e) = dl.get_entryfield(key, &format!("{}{}", nf, suf)).filter(|v| truthy(v)) {
                    rep(&mut s, &format!("<BDS>{}{}</BDS>", nf, tag), &format!("\\strng{{{}{}}}{{{}}}", nf, suf, e));
                }
            }
        }
        for (f, tag) in [("fullhash", "FULLHASH"), ("fullhashraw", "FULLHASHRAW"), ("bibnamehash", "BIBNAMEHASH"), ("namehash", "NAMEHASH")] {
            if let Some(e) = dl.get_entryfield(key, f).filter(|v| truthy(v)) {
                rep(&mut s, &format!("<BDS>{}</BDS>", tag), &format!("\\strng{{{}}}{{{}}}", f, e));
            }
        }
        for pn in &dmh.namelistsall {
            let Some(nl) = be.get_names(pn) else { continue };
            for n in &nl.names {
                let nid = n.id;
                match dl.nd(nl.id, nid).and_then(|d| d.hash.clone()).filter(|h| truthy(h)) {
                    Some(h) => rep(&mut s, &format!("<BDS>{}-PERNAMEHASH</BDS>", nid), &format!("hash={}", h)),
                    None => {
                        rep(&mut s, &format!(",<BDS>{}-PERNAMEHASH</BDS>", nid), "");
                        rep(&mut s, &format!("<BDS>{}-PERNAMEHASH</BDS>", nid), "");
                    }
                }
            }
        }
        if let Some(e) = dl.state.extranamedata.get(key).filter(|v| **v != 0) {
            rep(&mut s, "<BDS>EXTRANAME</BDS>", &format!("\\field{{extraname}}{{{}}}", e));
        }
        if let Some(e) = dl.state.extradatedata.get(key).filter(|v| **v != 0) {
            rep(&mut s, "<BDS>EXTRADATE</BDS>", &format!("\\field{{extradate}}{{{}}}", e));
        }
        if let Some(si) = dl.state.sortinitdata.get(key) {
            rep(&mut s, "<BDS>SORTINIT</BDS>", &format!("\\field{{sortinit}}{{{}}}", si));
            let h = crate::utils::md5_hex(&crate::sort::sortinit_collator(&dl.sortinit_locale).view_sort_key(si));
            rep(&mut s, "<BDS>SORTINITHASH</BDS>", &format!("\\field{{sortinithash}}{{{}}}", h));
        }
        if truthy(&dl.labelprefix) {
            rep(&mut s, "<BDS>LABELPREFIX</BDS>", &format!("\\field{{labelprefix}}{{{}}}", dl.labelprefix));
        }
        if dl.get_entryfield(key, "singletitle").is_some_and(truthy) {
            rep(&mut s, "<BDS>SINGLETITLE</BDS>", "\\true{singletitle}");
        }
        // s|^\s+<BDS>[^<]+</BDS>\n||gxms
        let mut out = String::with_capacity(s.len());
        for line in s.split_inclusive('\n') {
            let t = line.trim_start_matches(crate::unicode::is_space);
            let ws = line.len() - t.len();
            if ws > 0 && t.starts_with("<BDS>") && t.ends_with("</BDS>\n") && !t[5..t.len() - 7].contains('<') {
                continue;
            }
            out.push_str(line);
        }
        out
    }

    /// `output`: the whole .bbl text (before encoding).
    pub fn bbl_text(&mut self) -> String {
        let mut out = String::new();
        out.push_str(&format!(
            "% $ biblatex auxiliary file $\n% $ biblatex bbl format version {} $\n% Do not modify the above lines!\n%\n% This is an auxiliary file used by the 'biblatex' package.\n% This file may safely be deleted. It will be recreated by\n% biber as required.\n%\n\\begingroup\n\\makeatletter\n\\@ifundefined{{ver@biblatex.sty}}\n  {{\\@latex@error\n     {{Missing 'biblatex' package}}\n     {{The bibliography requires the 'biblatex' package.}}\n      \\aftergroup\\endinput}}\n  {{}}\n\\endgroup\n\n",
            self.version.bbl_version()
        ));
        if !self.preamble.is_empty() {
            let mut pa = self.preamble.join("%\n");
            if self.cfg.flag("output_safechars") {
                pa = crate::recode::latex_encode(&pa, self.cfg.gets("output_safecharsset"), self.version.behaviour().recode);
            } else {
                let oe = self.cfg.gets("output_encoding").to_string();
                if oe != "UTF-8" {
                    if let Some(enc) = crate::encoding::find(&oe) {
                        if !crate::encoding::can_encode(enc, &nfc(&pa)) {
                            pa = crate::recode::latex_encode(&pa, self.cfg.gets("output_safecharsset"), self.version.behaviour().recode);
                        }
                    }
                }
            }
            out.push_str(&format!("\\preamble{{%\n{}%\n}}\n\n", pa));
        }
        let mut secnums: Vec<String> = Vec::new();
        let entries_only = self.version.behaviour().bbl_sections_need_entries;
        for m in [
            self.out_entries.iter().filter(|(_, v)| !v.is_empty()).map(|(k, _)| k.clone()).collect::<Vec<_>>(),
            self.out_aliases.iter().filter(|(_, v)| !v.is_empty() && !entries_only).map(|(k, _)| k.clone()).collect(),
            self.out_missing.iter().filter(|(_, v)| !v.is_empty() && !entries_only).map(|(k, _)| k.clone()).collect(),
        ] {
            for k in m {
                if !secnums.contains(&k) {
                    secnums.push(k);
                }
            }
        }
        // entries exist for sections that were processed, even with no entries
        for k in self.out_entries.keys() {
            if !secnums.contains(k) && (self.out_entries[k].len() > 0) {
                secnums.push(k.clone());
            }
        }
        secnums.sort();
        let globalss = self.cfg.sortingtemplatename();
        let mut warns = Vec::new();
        for secnum in &secnums {
            out.push_str(&format!("\n\\refsection{{{}}}\n", secnum));
            let Some(si) = self.sections.iter().position(|s| s.number == *secnum) else { continue };
            let sec = &self.sections[si];
            let mut lists: Vec<&DataList> = self.datalists.iter().filter(|d| d.section == *secnum && !(d.sortingtemplatename == globalss && d.ltype == "entry")).collect();
            lists.sort_by(|a, b| a.sortingtemplatename.cmp(&b.sortingtemplatename));
            lists.extend(self.datalists.iter().filter(|d| d.section == *secnum && d.ltype == "entry" && d.sortingtemplatename == globalss));
            let empty = crate::fxhash::HashMap::default();
            let entries = self.out_entries.get(secnum).unwrap_or(&empty);
            for dl in lists {
                if dl.keys.is_empty() {
                    continue;
                }
                out.push_str(&format!("  \\datalist[{}]{{{}}}\n", dl.ltype, dl.name));
                for k in &dl.keys {
                    let Some(t) = entries.get(k) else { continue };
                    let mut es = self.instantiate_entry(sec, dl, t, k);
                    if self.cfg.flag("output_safechars") {
                        es = self.recode_entry(&es);
                    } else {
                        let oe = self.cfg.gets("output_encoding").to_string();
                        if oe != "UTF-8" {
                            if let Some(enc) = crate::encoding::find(&oe) {
                                if !crate::encoding::can_encode(enc, &nfc(&es)) {
                                    es = self.recode_entry(&es);
                                    warns.push(format!("The entry '{}' has characters which cannot be encoded in '{}'. Recoding problematic characters into macros.", k, oe));
                                }
                            }
                        }
                    }
                    out.push_str(&es);
                }
                out.push_str("  \\enddatalist\n");
            }
            if let Some(a) = self.out_aliases.get(secnum) {
                for v in a.values() {
                    out.push_str(v);
                }
            }
            if let Some(m) = self.out_missing.get(secnum) {
                for v in m.values() {
                    out.push_str(v);
                }
            }
            out.push_str("\\endrefsection\n");
        }
        out.push_str("\\endinput\n\n");
        for w in warns {
            self.warn(&w, None);
        }
        out
    }

    /// `_recode_entry`.
    fn recode_entry(&self, s: &str) -> String {
        let oe = self.cfg.gets("output_encoding").to_string();
        let enc = crate::encoding::find(&oe);
        let set = self.cfg.gets("output_safecharsset").to_string();
        let mut inverb = false;
        let mut acc = String::new();
        for line in s.split_inclusive('\n') {
            let t = line.trim_start_matches(crate::unicode::is_space);
            let mut keep = false;
            if inverb {
                if t.starts_with("\\endverb") || t.starts_with("\\endlverb") {
                    inverb = false;
                }
                keep = true;
            } else if t.starts_with("\\verb{") || t.starts_with("\\lverb{") {
                inverb = true;
            } else if t.starts_with("\\entry{") || t.starts_with("\\inset{") || t.starts_with("\\set{") {
                keep = true;
            }
            let ok = keep && enc.is_some_and(|e| crate::encoding::can_encode(e, &nfc(line)));
            if ok {
                acc.push_str(line);
            } else {
                acc.push_str(&crate::recode::latex_encode(line, &set, self.version.behaviour().recode));
            }
        }
        acc
    }
}

/// `s|,\s+TAG||gxms`.
fn remove_comma_ws_tag(s: &mut String, tag: &str) {
    while let Some(p) = s.find(tag) {
        let before = &s[..p];
        let t = before.trim_end_matches(crate::unicode::is_space);
        if t.len() < before.len() && t.ends_with(',') {
            let start = t.len() - 1;
            s.replace_range(start..p + tag.len(), "");
        } else {
            break;
        }
    }
}
