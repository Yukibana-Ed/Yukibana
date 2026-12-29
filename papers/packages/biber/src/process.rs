//! The entry processing of Biber.pm that runs per section
//! (`process_entries_static`) and per list (`process_lists`: name
//! disambiguation, visible names, hashes, extra* tracking, context data),
//! plus the name hashes of Biber::Internals.

use crate::biber::{Biber, Fatal};
use crate::entry::{Entry, LabelDateField, LabelDateInfo, Names, Value};
use crate::section::{DataList, Dis, SEP, incr};
use crate::unicode::{fc, nfc};
use crate::utils::{md5_hex, normalise_string_hash};

/// `%UNIQUENAME_CONTEXTS`.
fn uniquename_context(un: &str) -> Option<&'static str> {
    Some(match un {
        "false" => "none",
        "init" => "init",
        "full" => "initorfull",
        "allinit" => "init",
        "allfull" => "initorfull",
        "mininit" => "init",
        "minfull" => "initorfull",
        "minyearinit" => "init",
        "minyearfull" => "initorfull",
        _ => return None,
    })
}

fn truthy(s: &str) -> bool {
    !s.is_empty() && s != "0"
}

/// One name's disambiguation data (`process_namedis`).
pub struct NameDis {
    pub nlid: u32,
    pub nid: u32,
    pub nameun: String,
    pub namelistul: String,
    pub namestring: String,
    pub namestrings: Vec<String>,
    pub schema: Vec<Dis>,
}

impl Biber<'_> {
    /// A biblatex option as a string, at entry scope.
    pub fn bo(&self, opt: &str, bee: &str, key: &str) -> String {
        let s = self.cur_secnum();
        self.cfg.blx_str(Some(&s), opt, Some(bee), Some(key))
    }

    /// Perl truthiness of a biblatex option at entry scope.
    pub fn bf(&self, opt: &str, bee: &str, key: &str) -> bool {
        let s = self.cur_secnum();
        self.cfg.blx_flag(Some(&s), opt, Some(bee), Some(key))
    }

    /// A work uniqueness option (singletitle, uniquetitle, uniquebaretitle,
    /// uniquework, uniqueprimaryauthor) at entry scope. Before 2.24 biber
    /// asked for these without a section, which never finds per-entry
    /// options (`work_uniqueness_global_options`).
    pub fn bf_work(&self, opt: &str, bee: &str, key: &str) -> bool {
        if self.version.behaviour().work_uniqueness_global_options {
            return self.cfg.blx_flag(None, opt, Some(bee), Some(key));
        }
        self.bf(opt, bee, key)
    }

    /// An integer biblatex option at entry scope.
    pub fn bi(&self, opt: &str, bee: &str, key: &str) -> i64 {
        let s = self.cur_secnum();
        self.cfg.blx_int(Some(&s), opt, Some(bee), Some(key))
    }

    /// Whether a biblatex option exists at any scope (`%CONFIG_OPTSCOPE_BIBLATEX`).
    pub fn opt_scoped(&self, opt: &str) -> bool {
        self.cfg.scopes.optscope.contains_key(opt)
    }

    /// `strip_nonamestring`.
    pub fn strip_nonamestring(&self, s: &str, field: &str) -> String {
        let rules: Vec<(&str, &crate::regex::PerlRegex)> = self.cfg.nonamestring_re.iter().map(|r| (r.name.as_str(), &*r.re)).collect();
        crate::utils::strip_by_field(s, field, &rules, &|n| self.dfs_get(n))
    }

    /// `strip_nosort`.
    pub fn strip_nosort(&self, s: &str, field: &str) -> String {
        let rules: Vec<(&str, &crate::regex::PerlRegex)> = self.cfg.nosort_re.iter().map(|r| (r.name.as_str(), &*r.re)).collect();
        crate::utils::strip_by_field(s, field, &rules, &|n| self.dfs_get(n))
    }

    /// `normalise_string_sort`.
    pub fn normalise_string_sort(&self, s: &str, field: &str) -> String {
        if s.is_empty() {
            return String::new();
        }
        crate::utils::normalise_string_sort_stripped(&self.strip_nosort(s, field))
    }

    fn entry(&self, key: &str) -> &Entry {
        self.section().bibentry(key).expect("cited key has an entry")
    }

    /// `process_entries_static`.
    pub fn process_entries_static(&mut self) {
        let keys: Vec<String> = self.section().get_citekeys().to_vec();
        for k in keys {
            if self.section().bibentry(&k).is_none() {
                continue;
            }
            self.process_nocite(&k);
            self.process_labelname(&k);
            self.process_labeldate(&k);
            self.process_labeltitle(&k);
            self.process_presort(&k);
        }
    }

    fn process_nocite(&mut self, k: &str) {
        let s = self.section();
        if s.is_nocite(k) || (s.allkeys_nocite && !s.is_specificcitekey(k)) {
            self.section_mut().bibentry_mut(k).expect("entry").set_field("nocite", Value::Str("1".into()));
        }
    }

    fn process_labelname(&mut self, k: &str) {
        let be = self.entry(k);
        let bee = be.entrytype().to_string();
        let spec = self.blx_list("labelnamespec", Some(&bee));
        let nla = self.dm.helpers.namelistsall.clone();
        let mut lni = None;
        let mut lnfh = None;
        let mut warns = Vec::new();
        for h in &spec {
            let ln = &h.content;
            let lnameopt = ln.strip_prefix("short").filter(|s| !s.is_empty()).unwrap_or(ln);
            if !nla.iter().any(|x| x == ln) {
                warns.push(format!("Labelname candidate '{}' is not a name field - skipping", ln));
                continue;
            }
            let uo = format!("use{}", lnameopt);
            if self.opt_scoped(&uo) && !self.bf(&uo, &bee, k) {
                continue;
            }
            if be.get(ln).is_some_and(Value::truthy) {
                lni = Some(ln.clone());
                break;
            }
        }
        for h in &spec {
            let ln = &h.content;
            if ln.starts_with("short") && ln.len() > 5 {
                continue;
            }
            if !nla.iter().any(|x| x == ln) {
                continue;
            }
            let uo = format!("use{}", ln);
            if self.opt_scoped(&uo) && !self.bf(&uo, &bee, k) {
                continue;
            }
            if be.get(ln).is_some_and(Value::truthy) {
                lnfh = Some(ln.clone());
                break;
            }
        }
        for w in warns {
            self.warn(&w, None);
        }
        let be = self.section_mut().bibentry_mut(k).expect("entry");
        be.labelname_info = lni;
        be.labelnamefh_info = lnfh;
    }

    fn process_labeldate(&mut self, k: &str) {
        let be = self.entry(k);
        let bee = be.entrytype().to_string();
        if !self.cfg.blx_flag(None, "labeldateparts", Some(&bee), Some(k)) {
            return;
        }
        let spec = self.blx_list("labeldatespec", Some(&bee));
        let mut info: Option<LabelDateInfo> = None;
        for lds in &spec {
            let ld = &lds.content;
            match lds.attr("type") {
                Some("field") => {
                    let mut f = LabelDateField { year: ld.clone(), ..Default::default() };
                    let mut ldey = None;
                    let dt = ld.strip_suffix("date").unwrap_or(ld).to_string();
                    let split = !self.version.behaviour().labeldate_needs_datesplit || be.truthy(&format!("{dt}datesplit"));
                    if self.dm.field_is_datatype("date", ld) && split {
                        f.year = format!("{}year", dt);
                        ldey = Some(format!("{}endyear", dt));
                        f.month = Some(format!("{}month", dt));
                        f.day = Some(format!("{}day", dt));
                        f.hour = Some(format!("{}hour", dt));
                        f.minute = Some(format!("{}minute", dt));
                        f.second = Some(format!("{}second", dt));
                        f.timezone = Some(format!("{}timezone", dt));
                        f.source = dt;
                    } else {
                        f.pseudodate = true;
                        f.source = f.year.clone();
                    }
                    if be.get(&f.year).is_some() || ldey.as_ref().is_some_and(|e| be.get(e).is_some()) {
                        info = Some(LabelDateInfo::Field(f));
                        break;
                    }
                }
                Some("string") => {
                    info = Some(LabelDateInfo::Str(ld.clone()));
                    break;
                }
                _ => {}
            }
        }
        let be = self.section_mut().bibentry_mut(k).expect("entry");
        match &info {
            Some(LabelDateInfo::Field(df)) => {
                let g = |be: &Entry, f: &str| be.get(f).and_then(Value::as_str).map(str::to_string);
                if let Some(v) = g(be, &df.year) {
                    be.set_field("labelyear", Value::Str(v));
                }
                for (lf, src) in [("labelmonth", &df.month), ("labelday", &df.day), ("labelhour", &df.hour), ("labelminute", &df.minute), ("labelsecond", &df.second), ("labeltimezone", &df.timezone)] {
                    if let Some(s) = src {
                        if let Some(v) = g(be, s) {
                            be.set_field(lf, Value::Str(v));
                        }
                    }
                }
                be.set_field("labeldatesource", Value::Str(df.source.clone()));
                let ytype = df.year.strip_suffix("year").unwrap_or("").to_string();
                let ey = format!("{}endyear", ytype);
                if be.exists(&ey) && g(be, &df.year).unwrap_or_default() != g(be, &ey).unwrap_or_default() {
                    let v = format!("{}\\bibdatedash {}", g(be, "labelyear").unwrap_or_default(), g(be, &ey).unwrap_or_default());
                    be.set_field("labelyear", Value::Str(v));
                }
                if !df.pseudodate {
                    for (part, lf, src) in [("month", "labelmonth", &df.month), ("day", "labelday", &df.day), ("hour", "labelhour", &df.hour), ("minute", "labelminute", &df.minute), ("second", "labelsecond", &df.second)] {
                        let ef = format!("{}end{}", ytype, part);
                        let ev = g(be, &ef).unwrap_or_default();
                        if truthy(&ev) && src.as_ref().and_then(|s| g(be, s)).unwrap_or_default() != ev {
                            let v = format!("{}\\bibdatedash {}", g(be, lf).unwrap_or_default(), ev);
                            be.set_field(lf, Value::Str(v));
                        }
                    }
                }
            }
            Some(LabelDateInfo::Str(ys)) => {
                if truthy(ys) {
                    be.set_field("labeldatesource", Value::Str(ys.clone()));
                }
            }
            None => {}
        }
        be.labeldate_info = info;
    }

    fn process_labeltitle(&mut self, k: &str) {
        let bee = self.entry(k).entrytype().to_string();
        let spec = self.blx_list("labeltitlespec", Some(&bee));
        let be = self.section_mut().bibentry_mut(k).expect("entry");
        for h in &spec {
            if let Some(v) = be.get(&h.content).filter(|v| v.truthy()).cloned() {
                be.labeltitle_info = Some(h.content.clone());
                be.set_field("labeltitle", v);
                break;
            }
        }
    }

    fn process_presort(&mut self, k: &str) {
        let ps = self.entry(k).get_str("presort").to_string();
        if truthy(&ps) {
            let s = self.cur_secnum();
            self.cfg.set_blx(Some(&s), "presort", crate::config::BlxVal::Str(ps), Some(("ENTRY", k)));
        }
    }

    /// `process_lists`.
    pub fn process_lists(&mut self) -> Result<(), Fatal> {
        let secnum = self.cur_secnum();
        let idxs: Vec<usize> = (0..self.datalists.len()).filter(|i| self.datalists[*i].section == secnum).collect();
        for i in idxs {
            let mut dl = std::mem::take(&mut self.datalists[i]);
            let r = self.process_list(&mut dl);
            self.datalists[i] = dl;
            r?;
        }
        Ok(())
    }

    fn process_list(&mut self, dl: &mut DataList) -> Result<(), Fatal> {
        dl.reset_state();
        for t in [&mut dl.sortingnamekeytemplatename, &mut dl.uniquenametemplatename, &mut dl.labelalphanametemplatename, &mut dl.namehashtemplatename] {
            if t.is_empty() {
                *t = "global".into();
            }
        }
        dl.keys = self.section().get_citekeys().to_vec();
        let tool = self.cfg.flag("tool");
        if !tool {
            dl.unulchanged = true;
            self.process_entries_pre(dl)?;
            self.uniqueness(dl)?;
        }
        self.process_visible_names(dl);
        if !tool {
            self.process_entries_post(dl)?;
            self.process_entries_final(dl);
        }
        if !dl.filters.is_empty() {
            let mut flist: Vec<String> = Vec::new();
            for k in &dl.keys {
                let be = self.entry(k);
                if dl.filters.iter().all(|grp| grp.iter().any(|(t, v)| check_list_filter(t, v, be))) {
                    flist.push(k.clone());
                }
            }
            let sets: Vec<String> = flist.iter().filter(|k| self.entry(k).entrytype() == "set").cloned().collect();
            let mode = self.version.behaviour().set_members_after_filter;
            for k in dl.keys.iter().filter(|_| mode != crate::version::SetMembers::None) {
                let be = self.entry(k);
                if mode == crate::version::SetMembers::AnyEntryset {
                    // `first {$be->get_field('entryset')} @sets`
                    if !sets.is_empty() && be.get_list("entryset").is_some() {
                        flist.push(k.clone());
                    }
                    continue;
                }
                if be.entrytype() == "set" {
                    continue;
                }
                if be.get_list("entryset").is_some_and(|es| es.iter().any(|p| sets.contains(p))) {
                    flist.push(k.clone());
                }
            }
            let mut seen = crate::fxhash::HashSet::default();
            flist.retain(|k| seen.insert(k.clone()));
            dl.keys = flist;
        }
        self.generate_sortinfo(dl);
        let pending = std::mem::take(self.pending_warnings.get_mut());
        for w in pending {
            self.warn(&w, None);
        }
        self.sort_list(dl)?;
        if !tool {
            self.generate_contextdata(dl);
        }
        Ok(())
    }

    /// `process_namedis`.
    pub fn process_namedis(&self, k: &str, dl: &DataList) -> Result<Vec<NameDis>, Fatal> {
        let be = self.entry(k);
        let bee = be.entrytype().to_string();
        let un = self.bo("uniquename", &bee, k);
        let ul = self.bo("uniquelist", &bee, k);
        let secnum = self.cur_secnum();
        let untname = self.cfg.get_blx(Some(&secnum), "uniquenametemplatename", None, Some(k)).and_then(|v| v.as_str()).map(str::to_string).unwrap_or_else(|| dl.uniquenametemplatename.clone());
        let mut out = Vec::new();
        // Before 2.24 (`per_name_options_persist`) these three are single
        // variables of the whole loop, which list and name settings overwrite.
        let persist = self.version.behaviour().per_name_options_persist;
        let (mut untname, mut ul, mut un) = (untname, ul, un);
        for pn in &self.dm.helpers.namelistsall {
            let Some(nl) = be.get_names(pn) else { continue };
            let nluntname = nl.opt("uniquenametemplatename").map(str::to_string).unwrap_or_else(|| untname.clone());
            let nlul = nl.opt("uniquelist").map(str::to_string).unwrap_or_else(|| ul.clone());
            let nlun = nl.opt("uniquename").map(str::to_string).unwrap_or_else(|| un.clone());
            if persist {
                (untname, ul, un) = (nluntname.clone(), nlul.clone(), nlun.clone());
            }
            for n in &nl.names {
                let nuntname = n.opt("uniquenametemplatename").map(str::to_string).unwrap_or_else(|| if persist { untname.clone() } else { nluntname.clone() });
                let nameun = n.opt("uniquename").map(str::to_string).unwrap_or_else(|| if persist { un.clone() } else { nlun.clone() });
                if persist {
                    (untname, un) = (nuntname.clone(), nameun.clone());
                }
                let Some(tmpl) = self.cfg.uniquenametemplate.get(&nuntname) else {
                    return Err(Fatal);
                };
                let useok = |npn: &str| -> bool {
                    let m = format!("use{}", npn);
                    let mut ok = self.bf(&m, &bee, k);
                    if let Some(v) = nl.opt(&m) {
                        ok = truthy(v);
                    }
                    if let Some(v) = n.opt(&m) {
                        ok = truthy(v);
                    }
                    ok
                };
                let mut base = String::new();
                let mut baseparts = Vec::new();
                for np in tmpl {
                    if !np.base.as_deref().is_some_and(truthy) {
                        continue;
                    }
                    let p = n.namepart(&np.namepart);
                    if truthy(p) {
                        if np.use_.as_deref().is_some_and(truthy) && !useok(&np.namepart) {
                            continue;
                        }
                        base.push_str(p);
                        baseparts.push(np.namepart.clone());
                    }
                }
                let mut namestring = base.clone();
                let mut namestrings = vec![base.clone()];
                let mut schema = vec![Dis::Base(baseparts)];
                for np in tmpl {
                    if np.base.as_deref().is_some_and(truthy) {
                        continue;
                    }
                    if np.disambiguation.as_deref() == Some("none") {
                        continue;
                    }
                    let npn = &np.namepart;
                    let level = match np.disambiguation.as_deref() {
                        Some(d) => Some(d.to_string()),
                        None => uniquename_context(if nameun.is_empty() { "false" } else { &nameun }).map(str::to_string),
                    };
                    let lastns = namestrings.last().cloned().unwrap_or_default();
                    let p = n.namepart(npn);
                    if truthy(p) {
                        let pi = n.initials(npn).join("");
                        if np.use_.as_deref().is_some_and(truthy) && !useok(npn) {
                            continue;
                        }
                        namestring.push_str(p);
                        let level = level.map(|l| fc(&l)).unwrap_or_default();
                        if level == "full" {
                            namestrings.push(format!("{}{}", lastns, p));
                            schema.push(Dis::Part(npn.clone(), "fullonly".into()));
                        }
                        if level == "initorfull" {
                            namestrings.push(format!("{}{}", lastns, pi));
                            schema.push(Dis::Part(npn.clone(), "init".into()));
                            namestrings.push(format!("{}{}", lastns, p));
                            schema.push(Dis::Part(npn.clone(), "full".into()));
                        } else if level == "init" {
                            namestrings.push(format!("{}{}", lastns, pi));
                            schema.push(Dis::Part(npn.clone(), "init".into()));
                        }
                    }
                }
                out.push(NameDis {
                    nlid: nl.id,
                    nid: n.id,
                    nameun,
                    namelistul: nlul.clone(),
                    namestring: self.strip_nonamestring(&namestring, &nl.ntype),
                    namestrings: namestrings.iter().map(|s| self.strip_nonamestring(s, &nl.ntype)).collect(),
                    schema,
                });
            }
        }
        Ok(out)
    }

    fn process_entries_pre(&mut self, dl: &mut DataList) -> Result<(), Fatal> {
        let keys: Vec<String> = self.section().get_citekeys().to_vec();
        for k in keys {
            let nd = match self.process_namedis(&k, dl) {
                Ok(nd) => nd,
                Err(_) => {
                    return self.error("No uniquenametemplate found, cannot continue.");
                }
            };
            for d in nd {
                if d.nameun == "false" && d.namelistul == "false" {
                    continue;
                }
                dl.set_namedis(d.nlid, d.nid, d.namestring, d.namestrings, d.schema);
            }
        }
        Ok(())
    }

    fn uniqueness(&mut self, dl: &mut DataList) -> Result<(), Fatal> {
        let mut first_ul_pass = true;
        loop {
            if dl.unulchanged {
                dl.unulchanged = false;
                self.create_uniquename_info(dl);
                self.generate_uniquename(dl);
            } else {
                break;
            }
            if first_ul_pass || dl.unulchanged {
                dl.unulchanged = false;
                first_ul_pass = false;
                self.create_uniquelist_info(dl);
                self.generate_uniquelist(dl);
            } else {
                break;
            }
        }
        Ok(())
    }

    fn effective_un(&self, be: &Entry, nl: &Names, k: &str) -> String {
        let mut un = self.bo("uniquename", be.entrytype(), k);
        if let Some(v) = nl.opt("uniquename") {
            un = v.to_string();
        }
        un
    }

    /// The uniquename value of each name of a labelname list for the two
    /// name loops of `create_uniquename_info` and `generate_uniquename`, and
    /// the position at which the first loop gives up on the entry.
    ///
    /// 2.24: each name's own value or the list's, the same in both loops,
    /// never giving up (a "false" name is skipped). Before 2.24
    /// (`per_name_options_persist`) a name's value stays for the names after
    /// it, a "false" ends the entry (`next MAIN`), and the second loop uses
    /// the value left after the first for every name.
    fn labelname_uns(&self, un: &str, nl: &Names) -> NameUns {
        let mut first = Vec::with_capacity(nl.names.len());
        if !self.version.behaviour().per_name_options_persist {
            first.extend(nl.names.iter().map(|n| n.opt("uniquename").unwrap_or(un).to_string()));
            return NameUns { second: first.clone(), first, stop: None };
        }
        let mut cur = un.to_string();
        let mut stop = None;
        for (i, n) in nl.names.iter().enumerate() {
            if let Some(v) = n.opt("uniquename") {
                cur = v.to_string();
            }
            first.push(cur.clone());
            if cur == "false" && stop.is_none() {
                stop = Some(i);
            }
        }
        NameUns { second: vec![cur; nl.names.len()], first, stop }
    }

    fn effective_ul(&self, be: &Entry, nl: &Names, k: &str) -> String {
        let mut ul = self.bo("uniquelist", be.entrytype(), k);
        if let Some(v) = nl.opt("uniquelist").filter(|v| truthy(v)) {
            ul = v.to_string();
        }
        ul
    }

    fn create_uniquename_info(&self, dl: &mut DataList) {
        dl.reset_uniquenamecount();
        for k in self.section().get_citekeys() {
            let be = self.entry(k);
            let Some(lni) = &be.labelname_info else { continue };
            let Some(nl) = be.get_names(lni) else { continue };
            let nlid = nl.id;
            let un = self.effective_un(be, nl, k);
            let ul = dl.get_uniquelist(nlid);
            let maxcn = self.bi("maxcitenames", be.entrytype(), k);
            let mincn = self.bi("mincitenames", be.entrytype(), k);
            let num_names = nl.count() as i64;
            let morenames = nl.morenames;
            let mut truncnames = crate::fxhash::HashSet::default();
            let mut basenames = Vec::new();
            let mut allnames = Vec::new();
            let uns = self.labelname_uns(&un, nl);
            if uns.stop.is_some() {
                continue;
            }
            for (n, nun) in nl.names.iter().zip(&uns.first) {
                if nun == "false" {
                    continue;
                }
                let idx = n.index as i64;
                if matches!(nun.as_str(), "allinit" | "allfull" | "minyearinit" | "minyearfull") || ul.is_some_and(|u| u > 0 && idx <= u as i64) || morenames || num_names <= maxcn || idx <= mincn {
                    truncnames.insert(n.id);
                    if matches!(nun.as_str(), "mininit" | "minfull" | "minyearinit" | "minyearfull") {
                        let d = dl.nd(nlid, n.id);
                        if let Some(b) = d.and_then(|d| d.basenamestring.clone()) {
                            basenames.push(b);
                        } else {
                            basenames.push(String::new());
                        }
                        allnames.push(d.map(|d| d.namestring.clone()).unwrap_or_default());
                    }
                }
            }
            let mut min_basename = String::new();
            let mut min_namestring = String::new();
            let min = if self.version.behaviour().per_name_options_persist {
                uns.second.last().is_some_and(|u| matches!(u.as_str(), "mininit" | "minfull" | "minyearinit" | "minyearfull"))
            } else {
                !basenames.is_empty()
            };
            if min {
                min_basename = basenames.join(SEP);
                min_namestring = allnames.join(SEP);
                if (basenames.len() as i64) < num_names || morenames {
                    min_basename.push_str("\u{10FFFD}et al");
                    min_namestring.push_str("\u{10FFFD}et al");
                }
            }
            let eul = self.effective_ul(be, nl, k);
            for (n, nun) in nl.names.iter().zip(&uns.second) {
                let nid = n.id;
                if nun == "false" {
                    continue;
                }
                let namestrings = dl.nd(nlid, nid).map(|d| d.namestrings.clone()).unwrap_or_default();
                let (scope, nskey) = match nun.as_str() {
                    "init" | "full" | "allinit" | "allfull" => ("global".to_string(), namestrings.join(SEP)),
                    "mininit" | "minfull" => {
                        dl.nd_mut(nlid, nid).unmininfo = Some(min_basename.clone());
                        (min_basename.clone(), min_namestring.clone())
                    }
                    "minyearinit" | "minyearfull" => {
                        let ly = be.get_str("labelyear");
                        dl.nd_mut(nlid, nid).unmininfo = Some(format!("{}{}", min_basename, ly));
                        (format!("{}{}", min_basename, ly), format!("{}{}", min_namestring, ly))
                    }
                    _ => (String::new(), String::new()),
                };
                if truncnames.contains(&nid) {
                    for ns in &namestrings {
                        dl.add_uniquenamecount(ns, &scope, &nskey);
                    }
                }
                if eul != "false" {
                    for ns in &namestrings {
                        dl.add_uniquenamecount_all(ns, &scope, &nskey);
                    }
                }
            }
        }
    }

    fn generate_uniquename(&self, dl: &mut DataList) {
        for k in self.section().get_citekeys() {
            let be = self.entry(k);
            let Some(lni) = &be.labelname_info else { continue };
            let Some(nl) = be.get_names(lni) else { continue };
            let nlid = nl.id;
            let un = self.effective_un(be, nl, k);
            let ul = dl.get_uniquelist(nlid);
            let maxcn = self.bi("maxcitenames", be.entrytype(), k);
            let mincn = self.bi("mincitenames", be.entrytype(), k);
            let num_names = nl.count() as i64;
            let morenames = nl.morenames;
            let mut truncnames = crate::fxhash::HashSet::default();
            let uns = self.labelname_uns(&un, nl);
            for (i, (n, nun)) in nl.names.iter().zip(&uns.first).enumerate() {
                if uns.stop == Some(i) {
                    break;
                }
                if nun == "false" {
                    continue;
                }
                let idx = n.index as i64;
                if matches!(nun.as_str(), "allinit" | "allfull") || ul.is_some_and(|u| u > 0 && idx <= u as i64) || morenames || num_names <= maxcn || idx <= mincn {
                    truncnames.insert(n.id);
                } else {
                    dl.reset_uniquename(nlid, n.id);
                }
            }
            if uns.stop.is_some() {
                continue;
            }
            let eul = self.effective_ul(be, nl, k);
            for (n, nun) in nl.names.iter().zip(&uns.second) {
                let nid = n.id;
                if nun == "false" {
                    continue;
                }
                let (namestrings, schema, unmin) = match dl.nd(nlid, nid) {
                    Some(d) => (d.namestrings.clone(), d.namedisschema.clone(), d.unmininfo.clone()),
                    None => (Vec::new(), Vec::new(), None),
                };
                let scope = if matches!(nun.as_str(), "mininit" | "minfull" | "minyearinit" | "minyearfull") { unmin.unwrap_or_default() } else { "global".to_string() };
                if truncnames.contains(&nid) {
                    for (i, ns) in namestrings.iter().enumerate() {
                        if dl.get_numofuniquenames(ns, &scope) == 1 {
                            dl.set_uniquename(nlid, nid, schema[i].clone());
                            break;
                        }
                    }
                    if dl.nd(nlid, nid).and_then(|d| d.un.as_ref()).is_none() {
                        if let Some(s0) = schema.first() {
                            dl.set_uniquename(nlid, nid, s0.clone());
                        }
                    }
                }
                if eul != "false" {
                    let mut set = false;
                    for (i, ns) in namestrings.iter().enumerate() {
                        if dl.get_numofuniquenames_all(ns, &scope) == 1 {
                            dl.nd_mut(nlid, nid).unall = Some(schema[i].clone());
                            set = true;
                            break;
                        }
                    }
                    if !set && dl.nd(nlid, nid).and_then(|d| d.unall.as_ref()).is_none() {
                        if let Some(s0) = schema.first() {
                            dl.nd_mut(nlid, nid).unall = Some(s0.clone());
                        }
                    }
                }
            }
        }
    }

    fn ul_namelist(dl: &DataList, nlid: u32, nid: u32, namelist: &mut Vec<String>, minyear: Option<&mut Vec<String>>) {
        let Some(d) = dl.nd(nlid, nid) else { return };
        match &d.unall {
            None | Some(Dis::Base(_)) => {
                if let Some(b) = &d.basenamestring {
                    namelist.push(b.clone());
                    if let Some(m) = minyear {
                        m.push(b.clone());
                    }
                }
            }
            Some(unall) => {
                let mut my = minyear;
                for (i, nss) in d.namedisschema.iter().enumerate() {
                    if nss == unall {
                        if let Some(ns) = d.namestrings.get(i) {
                            namelist.push(ns.clone());
                        }
                        if let Some(m) = my.as_deref_mut() {
                            m.push(d.namestrings.get(i).cloned().unwrap_or_default());
                        }
                    }
                }
            }
        }
    }

    fn create_uniquelist_info(&self, dl: &mut DataList) {
        dl.reset_uniquelistcount();
        for k in self.section().get_citekeys() {
            let be = self.entry(k);
            let maxcn = self.bi("maxcitenames", be.entrytype(), k);
            let mincn = self.bi("mincitenames", be.entrytype(), k);
            let Some(lni) = &be.labelname_info else { continue };
            let Some(nl) = be.get_names(lni) else { continue };
            let nlid = nl.id;
            let labelyear = be.get(  "labelyear").and_then(Value::as_str).map(str::to_string);
            let ul = self.effective_ul(be, nl, k);
            if ul == "false" {
                continue;
            }
            let num_names = nl.count() as i64;
            let mut namelist: Vec<String> = Vec::new();
            let mut ulminyear: Vec<String> = Vec::new();
            for n in &nl.names {
                let flag = ul == "minyear" && num_names > maxcn && (n.index as i64) <= mincn;
                if flag {
                    Self::ul_namelist(dl, nlid, n.id, &mut namelist, Some(&mut ulminyear));
                } else {
                    Self::ul_namelist(dl, nlid, n.id, &mut namelist, None);
                }
                *dl.state.ulc_partial.entry(namelist.join(SEP)).or_insert(0) += 1;
            }
            let j = namelist.join(SEP);
            *dl.state.ulc_final.entry(j.clone()).or_insert(0) += 1;
            if ul == "minyear" {
                if let Some(ly) = labelyear.as_deref().filter(|s| truthy(s)) {
                    *dl.state.ulc_finalyear.entry(ly.to_string()).or_default().entry(j.clone()).or_insert(0) += 1;
                }
            }
            if !ulminyear.is_empty() {
                let y = labelyear.clone().unwrap_or_else(|| "0".into());
                dl.state.ulc_minyear.entry(format!("{}{}{}", ulminyear.join(SEP), "\u{0}", y)).or_default().entry(String::new()).or_default().insert(j);
            }
        }
    }

    fn generate_uniquelist(&self, dl: &mut DataList) {
        for k in self.section().get_citekeys() {
            let be = self.entry(k);
            let labelyear = be.get("labelyear").and_then(Value::as_str).map(str::to_string);
            let maxcn = self.bi("maxcitenames", be.entrytype(), k);
            let mincn = self.bi("mincitenames", be.entrytype(), k);
            let Some(lni) = &be.labelname_info else { continue };
            let Some(nl) = be.get_names(lni) else { continue };
            let nlid = nl.id;
            let ul = self.effective_ul(be, nl, k);
            if ul == "false" {
                continue;
            }
            let num_names = nl.count() as i64;
            let mut namelist: Vec<String> = Vec::new();
            let mut skip = false;
            for n in &nl.names {
                Self::ul_namelist(dl, nlid, n.id, &mut namelist, None);
                if ul == "minyear" && num_names > maxcn && (n.index as i64) <= mincn {
                    let y = labelyear.clone().unwrap_or_else(|| "0".into());
                    let c = dl.state.ulc_minyear.get(&format!("{}{}{}", namelist.join(SEP), "\u{0}", y)).and_then(|m| m.get("")).map(|s| s.len()).unwrap_or(0);
                    if c == 1 {
                        skip = true;
                        break;
                    }
                }
                if dl.state.ulc_partial.get(&namelist.join(SEP)).copied().unwrap_or(0) == 1 {
                    break;
                }
            }
            if skip {
                continue;
            }
            // Before 2.17, uniquelist=minyear compares with lists of every year.
            let ul = if self.version.behaviour().uniquelist_minyear_same_year { ul.as_str() } else { "" };
            dl.set_uniquelist(nlid, nl.count(), &namelist, labelyear.as_deref(), ul, maxcn, mincn);
        }
    }

    fn process_visible_names(&self, dl: &mut DataList) {
        for k in self.section().get_citekeys() {
            let Some(be) = self.section().bibentry(k) else { continue };
            let bee = be.entrytype();
            let maxcn = self.bi("maxcitenames", bee, k);
            let mincn = self.bi("mincitenames", bee, k);
            let maxbn = self.bi("maxbibnames", bee, k);
            let minbn = self.bi("minbibnames", bee, k);
            let maxsn = self.bi("maxsortnames", bee, k);
            let minsn = self.bi("minsortnames", bee, k);
            let maxan = self.bi("maxalphanames", bee, k);
            let minan = self.bi("minalphanames", bee, k);
            let pluralothers = self.cfg.blx_flag(None, "pluralothers", None, None);
            for n in &self.dm.helpers.namelistsall {
                let Some(nl) = be.get_names(n) else { continue };
                let count = nl.count() as i64;
                let ul = dl.get_uniquelist(nl.id).map(|u| u as i64);
                let alpha = if count > maxan { count.min(minan) } else { count };
                let mut cite = if count > maxcn { ul.unwrap_or(count.min(mincn)) } else { count };
                if pluralothers && count - cite == 1 {
                    cite = count;
                }
                let bib = if count > maxbn { ul.unwrap_or(count.min(minbn)) } else { count };
                let sort = if count > maxsn { ul.unwrap_or(count.min(minsn)) } else { count };
                let d = dl.nld_mut(nl.id);
                d.viscite = cite.max(0) as usize;
                d.visbib = bib.max(0) as usize;
                d.vissort = sort.max(0) as usize;
                d.visalpha = alpha.max(0) as usize;
            }
        }
    }

    /// Each name's value of a per-name option, falling back to `base`
    /// (see [`crate::utils::per_item_values`]). With `skip_hashid`, names
    /// with a hash id do not read their options (the name hashes skip them
    /// first).
    pub fn per_name(&self, names: &[crate::entry::Name], opt: &str, base: &str, skip_hashid: bool) -> Vec<String> {
        let persist = self.version.behaviour().per_name_options_persist;
        crate::utils::per_item_values(names.iter().map(|n| if skip_hashid && n.hashid.as_deref().is_some_and(truthy) { None } else { n.opt(opt) }), base, persist)
    }

    fn nht_name(&self, k: &str, names: &Names, dl: &DataList) -> String {
        let s = self.cur_secnum();
        let mut n = self.cfg.get_blx(Some(&s), "namehashtemplatename", None, Some(k)).and_then(|v| v.as_str()).map(str::to_string).unwrap_or_else(|| dl.namehashtemplatename.clone());
        if let Some(v) = names.opt("namehashtemplatename") {
            n = v.to_string();
        }
        n
    }

    fn hash_of(s: &str) -> String {
        md5_hex(&nfc(&normalise_string_hash(s)))
    }

    fn nohashothers(&self, k: &str, names: &Names) -> bool {
        let be = self.entry(k);
        let mut nho = self.bf("nohashothers", be.entrytype(), k);
        if let Some(v) = names.opt("nohashothers") {
            nho = truthy(v);
        }
        nho
    }

    /// `_getnamehash`.
    pub fn getnamehash(&self, k: &str, names: &Names, dl: &DataList, bib: bool) -> Result<String, String> {
        let count = names.count();
        let d = dl.nld(names.id);
        let visible = d.map(|d| if bib { d.visbib } else { d.viscite }).unwrap_or(0);
        let nps = self.dm.get_constant_value("nameparts");
        let nhtname = self.nht_name(k, names, dl);
        let nns = self.per_name(names.first_n(visible), "namehashtemplatename", &nhtname, true);
        let mut hk = String::new();
        for (n, nn) in names.first_n(visible).iter().zip(nns) {
            if let Some(h) = n.hashid.as_deref().filter(|h| truthy(h)) {
                hk.push_str(h);
                continue;
            }
            let nht = self.cfg.namehashtemplate.get(&nn).ok_or_else(|| format!("No namehash template called '{}'", nn))?;
            for nt in &nps {
                hk.push_str(&n.hash_namepart(nt, nht));
            }
        }
        if !self.nohashothers(k, names) && (visible < count || names.morenames) {
            hk.push('+');
        }
        Ok(Self::hash_of(&hk))
    }

    /// `_getfullhash`.
    pub fn getfullhash(&self, k: &str, names: &Names, dl: &DataList) -> Result<String, String> {
        let nps = self.dm.get_constant_value("nameparts");
        let nhtname = self.nht_name(k, names, dl);
        let nns = self.per_name(&names.names, "namehashtemplatename", &nhtname, true);
        let mut hk = String::new();
        for (n, nn) in names.names.iter().zip(nns) {
            if let Some(h) = n.hashid.as_deref().filter(|h| truthy(h)) {
                hk.push_str(h);
                continue;
            }
            let nht = self.cfg.namehashtemplate.get(&nn).ok_or_else(|| format!("No namehash template called '{}'", nn))?;
            for nt in &nps {
                hk.push_str(&self.strip_nonamestring(&n.hash_namepart(nt, nht), &names.ntype));
            }
        }
        if names.morenames {
            hk.push('+');
        }
        Ok(Self::hash_of(&hk))
    }

    /// `_getfullhashraw`.
    pub fn getfullhashraw(&self, names: &Names) -> String {
        let nps = self.dm.get_constant_value("nameparts");
        let mut hk = String::new();
        for n in &names.names {
            for nt in &nps {
                let p = n.namepart(nt);
                if truthy(p) {
                    hk.push_str(&self.strip_nonamestring(p, &names.ntype));
                }
            }
        }
        if names.morenames {
            hk.push('+');
        }
        Self::hash_of(&hk)
    }

    /// `_getnamehash_u`.
    pub fn getnamehash_u(&self, k: &str, names: &Names, dl: &DataList) -> String {
        let count = names.count();
        let nlid = names.id;
        let visible = dl.nld(nlid).map(|d| d.viscite).unwrap_or(0);
        let s = self.cur_secnum();
        let mut untname = self.cfg.get_blx(Some(&s), "uniquenametemplatename", None, Some(k)).and_then(|v| v.as_str()).map(str::to_string).unwrap_or_else(|| dl.uniquenametemplatename.clone());
        if let Some(v) = names.opt("uniquenametemplatename") {
            untname = v.to_string();
        }
        let mut hk = String::new();
        let nuns = self.per_name(names.first_n(visible), "uniquenametemplatename", &untname, false);
        for (n, nun) in names.first_n(visible).iter().zip(nuns) {
            for np in self.cfg.uniquenametemplate.get(&nun).map(Vec::as_slice).unwrap_or(&[]) {
                if np.disambiguation.as_deref() == Some("none") {
                    continue;
                }
                let p = n.namepart(&np.namepart);
                if !truthy(p) {
                    continue;
                }
                if np.base.as_deref().is_some_and(truthy) {
                    hk.push_str(p);
                } else if let Some(Dis::Part(_, l)) = dl.nd(nlid, n.id).and_then(|d| d.un.as_ref()) {
                    if l == "full" || l == "fullonly" {
                        hk.push_str(p);
                    } else if l == "init" {
                        hk.push_str(&n.initials(&np.namepart).join(""));
                    }
                }
            }
        }
        if !self.nohashothers(k, names) && (visible < count || names.morenames) {
            hk.push('+');
        }
        Self::hash_of(&hk)
    }

    /// `_genpnhash`.
    fn genpnhash(&self, k: &str, names: &Names, n: &crate::entry::Name, dl: &DataList) -> Result<String, String> {
        if let Some(h) = n.hashid.as_deref().filter(|h| truthy(h)) {
            return Ok(Self::hash_of(h));
        }
        let mut nhtname = self.nht_name(k, names, dl);
        if let Some(v) = n.opt("namehashtemplatename") {
            nhtname = v.to_string();
        }
        let nht = self.cfg.namehashtemplate.get(&nhtname).ok_or_else(|| format!("No namehash template called '{}'", nhtname))?;
        let mut hk = String::new();
        for nt in self.dm.get_constant_value("nameparts") {
            hk.push_str(&n.hash_namepart(&nt, nht));
        }
        Ok(Self::hash_of(&hk))
    }

    fn labeltitle_string(&self, k: &str, dl: &DataList) -> String {
        let be = self.entry(k);
        let Some(lti) = &be.labeltitle_info else { return String::new() };
        match be.get(lti) {
            None => String::new(),
            Some(Value::Names(n)) if self.version.behaviour().labeltitle_names_by_ref => format!("Biber::Entry::Names=HASH({})", n.id),
            Some(Value::Names(n)) => self.getfullhash(k, n, dl).unwrap_or_default(),
            Some(Value::Str(s)) => s.clone(),
            Some(Value::List(l)) => l.join(""),
            Some(Value::Range(_)) => String::new(),
        }
    }

    fn process_entries_post(&mut self, dl: &mut DataList) -> Result<(), Fatal> {
        let keys: Vec<String> = self.section().get_citekeys().to_vec();
        for k in &keys {
            if let Err(e) = self.post_entry(k, dl) {
                self.error(&e)?;
            }
        }
        Ok(())
    }

    fn post_entry(&mut self, k: &str, dl: &mut DataList) -> Result<(), String> {
        let secnum = self.cur_secnum();
        let be = self.entry(k).clone();
        let bee = be.entrytype().to_string();
        // fullhash
        if let Some(lnfh) = be.labelnamefh_info.as_ref().and_then(|f| be.get_names(f)) {
            dl.set_entryfield(k, "fullhash", self.getfullhash(k, lnfh, dl)?);
            if self.version.behaviour().namehash_templates {
                dl.set_entryfield(k, "fullhashraw", self.getfullhashraw(lnfh));
            }
        }
        for n in &self.dm.helpers.namelistsall {
            if let Some(nv) = be.get_names(n) {
                dl.set_entryfield(k, &format!("{}fullhash", n), self.getfullhash(k, nv, dl)?);
                if self.version.behaviour().namehash_templates {
                    dl.set_entryfield(k, &format!("{}fullhashraw", n), self.getfullhashraw(nv));
                }
            }
        }
        let skiplab = self.bf("skiplab", &bee, k);
        // labelalpha
        if !skiplab && self.cfg.blx_flag(None, "labelalpha", Some(&bee), Some(k)) {
            if let Some((label, sortlabel)) = self.genlabel(k, dl) {
                dl.set_entryfield(k, "labelalpha", label);
                dl.set_entryfield(k, "sortlabelalpha", sortlabel);
            }
        }
        // extraalpha
        if self.cfg.blx_flag(None, "labelalpha", Some(&bee), Some(k)) {
            if let Some(la) = dl.get_entryfield(k, "labelalpha").filter(|s| truthy(s)).map(str::to_string) {
                incr(&mut dl.state.ladisambiguation, &la);
            }
        }
        // extradate
        if self.cfg.blx_flag(None, "labeldateparts", Some(&bee), Some(k)) && !skiplab {
            let mut contexthash = String::new();
            let context = if self.version.behaviour().extradate_context {
                self.blx_list("extradatecontext", None)
            } else {
                if let Some(Value::Names(n)) = be.labelname_info.as_deref().and_then(|f| be.get(f)) {
                    contexthash = self.getnamehash_u(k, n, dl);
                }
                Vec::new()
            };
            for f in context {
                let mut fieldc = f.content.clone();
                if fieldc.starts_with("label") && fieldc.len() > 5 {
                    fieldc = match fieldc.as_str() {
                        "labelname" => be.labelname_info.clone().unwrap_or_default(),
                        "labeltitle" => be.labeltitle_info.clone().unwrap_or_default(),
                        "labelnamefh" => be.labelnamefh_info.clone().unwrap_or_default(),
                        _ => String::new(),
                    };
                }
                if let Some(fv) = be.get(&fieldc).filter(|v| v.truthy()) {
                    contexthash = match fv {
                        Value::Names(n) if self.dm.field_is_datatype("name", &fieldc) => self.getnamehash_u(k, n, dl),
                        Value::List(l) => Self::hash_of(&l.join("")),
                        Value::Str(s) => Self::hash_of(s),
                        _ => String::new(),
                    };
                    break;
                }
            }
            let mut datestring = String::new();
            let mut edscope: Option<String> = None;
            for scope in &self.cfg.extradatespec {
                for field in scope {
                    if let Some(v) = be.get(field) {
                        datestring.push_str(v.as_str().unwrap_or(""));
                        edscope = Some(field.clone());
                        break;
                    }
                }
            }
            if let Some(e) = self.section_mut().bibentry_mut(k) {
                match &edscope {
                    Some(s) => e.set_field("extradatescope", Value::Str(s.clone())),
                    None => e.del_field("extradatescope"),
                }
            }
            dl.set_entryfield(k, "nametitledateparts", format!("{},{}", contexthash, datestring));
            dl.incr_seen_nametitledateparts(&contexthash, &datestring);
        }
        // extraname
        if !skiplab {
            if let Some(ln) = be.labelname_info.as_ref().and_then(|f| be.get_names(f)) {
                let nh = self.getnamehash_u(k, ln, dl);
                dl.set_entryfield(k, "labelnamehash", nh.clone());
                incr(&mut dl.state.seen_labelname, &nh);
            }
        }
        // extratitle
        if self.cfg.blx_flag(None, "labeltitle", Some(&bee), None) && !skiplab {
            let nh = be.labelname_info.as_ref().and_then(|f| be.get_names(f)).map(|ln| self.getnamehash_u(k, ln, dl)).unwrap_or_default();
            let ts = self.labeltitle_string(k, dl);
            dl.set_entryfield(k, "nametitle", format!("{},{}", nh, ts));
            dl.incr_seen_nametitle(&nh, &ts);
        }
        // extratitleyear
        if self.cfg.blx_flag(None, "labeltitleyear", Some(&bee), Some(k)) && !skiplab {
            let ts = self.labeltitle_string(k, dl);
            let ly = be.get_str("labelyear");
            let ys = if truthy(ly) { ly.to_string() } else if truthy(be.get_str("year")) { be.get_str("year").to_string() } else { String::new() };
            dl.set_entryfield(k, "titleyear", format!("{},{}", ts, ys));
            dl.incr_seen_titleyear(&ts, &ys);
        }
        // work uniqueness
        let ignore = self.cfg.state.uniqignore.get(k).cloned().unwrap_or_default();
        let ig = |kind: &str, f: &Option<String>| f.as_ref().is_some_and(|f| ignore.get(kind).is_some_and(|l| l.iter().any(|x| fc(x) == fc(f))));
        let skip = if self.version.behaviour().work_uniqueness_global_options {
            self.version.behaviour().work_uniqueness_skips_clones && be.get_list("options").is_some_and(|o| o.iter().any(|x| x == "skipbib"))
        } else {
            self.cfg.blx_flag(Some(&secnum), "skipbib", None, Some(k))
        };
        if !skip {
            let lni = &be.labelname_info;
            let lti = &be.labeltitle_info;
            if let Some(ln) = lni.as_ref().filter(|_| self.bf_work("singletitle", &bee, k)).and_then(|f| be.get_names(f)) {
                let id = self.getfullhash(k, ln, dl)?;
                if !(ig("singletitle", lni) && ig("singletitle", lti)) {
                    *dl.state.seenname.entry(id.clone()).or_insert(0) += 1;
                }
                dl.set_entryfield(k, "seenname", id);
            }
            if lti.is_some() && self.bf_work("uniquetitle", &bee, k) {
                let id = self.labeltitle_string(k, dl);
                if !ig("uniquetitle", lti) {
                    *dl.state.seentitle.entry(id.clone()).or_insert(0) += 1;
                }
                dl.set_entryfield(k, "seentitle", id);
            }
            if lti.is_some() && lni.is_none() && self.bf_work("uniquebaretitle", &bee, k) {
                let id = self.labeltitle_string(k, dl);
                if !ig("uniquebaretitle", lti) {
                    *dl.state.seenbaretitle.entry(id.clone()).or_insert(0) += 1;
                }
                dl.set_entryfield(k, "seenbaretitle", id);
            }
            if let (Some(ln), true) = (lni.as_ref().and_then(|f| be.get_names(f)), lti.is_some() && self.bf_work("uniquework", &bee, k)) {
                let id = format!("{}{}", self.getfullhash(k, ln, dl)?, self.labeltitle_string(k, dl));
                if !(ig("uniquework", lni) && ig("uniquework", lti)) {
                    *dl.state.seenwork.entry(id.clone()).or_insert(0) += 1;
                }
                dl.set_entryfield(k, "seenwork", id);
            }
        }
        // namehash
        if let Some(ln) = be.labelname_info.as_ref().and_then(|f| be.get_names(f)) {
            dl.set_entryfield(k, "namehash", self.getnamehash(k, ln, dl, false)?);
            dl.set_entryfield(k, "bibnamehash", self.getnamehash(k, ln, dl, true)?);
        }
        for n in &self.dm.helpers.namelistsall {
            if let Some(nv) = be.get_names(n) {
                dl.set_entryfield(k, &format!("{}namehash", n), self.getnamehash(k, nv, dl, false)?);
                dl.set_entryfield(k, &format!("{}bibnamehash", n), self.getnamehash(k, nv, dl, true)?);
            }
        }
        // per-name hashes
        for pn in self.dm.helpers.namelistsall.clone() {
            let Some(nl) = be.get_names(&pn) else { continue };
            for n in &nl.names {
                let h = self.genpnhash(k, nl, n, dl)?;
                dl.nd_mut(nl.id, n.id).hash = Some(h.clone());
                if let Some(Value::Names(nn)) = self.section_mut().bibentry_mut(k).and_then(|e| e.datafields.get_mut(&pn)) {
                    if let Some(x) = nn.names.iter_mut().find(|x| x.id == n.id) {
                        x.hash = Some(h);
                    }
                }
            }
        }
        // uniqueprimaryauthor
        if let Some(nl) = be.labelname_info.as_ref().and_then(|f| be.get_names(f)) {
            if self.bf_work("uniqueprimaryauthor", &bee, k) {
                if let Some(first) = nl.names.first() {
                    let nd = self.process_namedis(k, dl).map_err(|_| "No uniquenametemplate".to_string())?;
                    if let Some(d) = nd.iter().find(|d| d.nlid == nl.id && d.nid == first.id) {
                        let mut pabase = String::new();
                        for (i, se) in d.schema.iter().enumerate() {
                            if se.is_base() {
                                pabase = d.namestrings[i].clone();
                            }
                        }
                        dl.set_entryfield(k, "seenprimaryauthor", pabase.clone());
                        let h = dl.nd(nl.id, first.id).and_then(|x| x.hash.clone()).unwrap_or_default();
                        dl.state.seenpa.entry(pabase).or_default().insert(h);
                    }
                }
            }
        }
        Ok(())
    }

    fn process_entries_final(&self, dl: &mut DataList) {
        for k in self.section().get_citekeys() {
            let be = self.entry(k);
            let bee = be.entrytype();
            if self.bf_work("singletitle", bee, k) {
                if let Some(sn) = dl.get_entryfield(k, "seenname") {
                    if dl.state.seenname.get(sn).copied().unwrap_or(0) < 2 {
                        dl.set_entryfield(k, "singletitle", "1".into());
                    }
                }
            }
            if self.bf_work("uniquetitle", bee, k) {
                if let Some(sn) = dl.get_entryfield(k, "seentitle") {
                    if dl.state.seentitle.get(sn).copied().unwrap_or(0) < 2 {
                        dl.set_entryfield(k, "uniquetitle", "1".into());
                    }
                }
            }
            if self.bf_work("uniquebaretitle", bee, k) {
                if let Some(sn) = dl.get_entryfield(k, "seenbaretitle") {
                    if dl.state.seenbaretitle.get(sn).copied().unwrap_or(0) < 2 {
                        dl.set_entryfield(k, "uniquebaretitle", "1".into());
                    }
                }
            }
            if self.bf_work("uniquework", bee, k) {
                if let Some(sn) = dl.get_entryfield(k, "seenwork").filter(|s| truthy(s)) {
                    if dl.state.seenwork.get(sn).copied().unwrap_or(0) < 2 {
                        dl.set_entryfield(k, "uniquework", "1".into());
                    }
                }
            }
            if self.bf_work("uniqueprimaryauthor", bee, k) {
                if let Some(sn) = dl.get_entryfield(k, "seenprimaryauthor").filter(|s| truthy(s)) {
                    if dl.state.seenpa.get(sn).map(|s| s.len()).unwrap_or(0) < 2 {
                        dl.set_entryfield(k, "uniqueprimaryauthor", "1".into());
                    }
                }
            }
        }
    }

    fn generate_contextdata(&self, dl: &mut DataList) {
        let keys = dl.keys.clone();
        for key in &keys {
            let be = self.entry(key);
            let bee = be.entrytype();
            if bee == "set" {
                let es: Vec<String> = if self.cfg.blx_flag(None, "sortsets", None, None) {
                    let setkeys = be.get_list("entryset").cloned().unwrap_or_default();
                    let mut idx: Vec<usize> = setkeys.iter().filter_map(|e| dl.keys.iter().position(|k| k == e)).collect();
                    idx.sort();
                    idx.into_iter().map(|i| dl.keys[i].clone()).collect()
                } else {
                    be.get_list("entryset").cloned().unwrap_or_default()
                };
                dl.state.entrysets.insert(key.clone(), es);
            }
            if !self.bf("skiplab", bee, key) {
                if let Some(lnh) = dl.get_entryfield(key, "labelnamehash").filter(|s| truthy(s)).map(str::to_string) {
                    if dl.state.seen_labelname.get(&lnh).copied().unwrap_or(0) > 1 {
                        let v = incr(&mut dl.state.seen_extraname, &lnh);
                        dl.state.extranamedata.insert(key.clone(), v);
                    }
                }
                if self.cfg.blx_flag(None, "labeldateparts", Some(bee), Some(key)) {
                    let ntd = dl.get_entryfield(key, "nametitledateparts").unwrap_or("").to_string();
                    if dl.state.seen_nametitledateparts.get(&ntd).copied().unwrap_or(0) > 1 {
                        let v = incr(&mut dl.state.seen_extradate, &ntd);
                        dl.state.extradatedata.insert(key.clone(), v);
                    }
                }
                if self.cfg.blx_flag(None, "labeltitle", Some(bee), Some(key)) {
                    let nt = dl.get_entryfield(key, "nametitle").unwrap_or("").to_string();
                    if dl.state.seen_nametitle.get(&nt).copied().unwrap_or(0) > 1 {
                        let v = incr(&mut dl.state.seen_extratitle, &nt);
                        dl.state.extratitledata.insert(key.clone(), v);
                    }
                }
                if self.cfg.blx_flag(None, "labeltitleyear", Some(bee), Some(key)) {
                    let ty = dl.get_entryfield(key, "titleyear").unwrap_or("").to_string();
                    if dl.state.seen_titleyear.get(&ty).copied().unwrap_or(0) > 1 {
                        let v = incr(&mut dl.state.seen_extratitleyear, &ty);
                        dl.state.extratitleyeardata.insert(key.clone(), v);
                    }
                }
                if self.cfg.blx_flag(None, "labelalpha", Some(bee), Some(key)) {
                    let la = dl.get_entryfield(key, "labelalpha").map(str::to_string);
                    if let Some(la) = &la {
                        dl.state.labelalphadata.insert(key.clone(), la.clone());
                    }
                    let la = la.unwrap_or_default();
                    if dl.state.ladisambiguation.get(&la).copied().unwrap_or(0) > 1 {
                        let v = incr(&mut dl.state.seen_extraalpha, &la);
                        dl.state.extraalphadata.insert(key.clone(), v);
                    }
                }
            }
            let lni = be.labelname_info.clone();
            for nf in &self.dm.helpers.namelists {
                let Some(nl) = be.get_names(nf) else { continue };
                if lni.as_deref() != Some(nf.as_str()) {
                    continue;
                }
                for n in &nl.names {
                    let Some(d) = dl.nd(nl.id, n.id) else { continue };
                    let Some(un) = d.un.clone() else { continue };
                    let schema = d.namedisschema.clone();
                    let mut pnun: crate::fxhash::HashMap<String, String> = crate::fxhash::HashMap::default();
                    for (i, nss) in schema.iter().enumerate() {
                        if *nss == un {
                            let mut dis: Vec<&Dis> = if i >= 2 { schema[1..i].iter().filter(|x| !x.is_base() && x.second() != "full").collect() } else { Vec::new() };
                            dis.push(&schema[i]);
                            pnun = dis.iter().map(|x| (x.first().to_string(), if x.second() == "fullonly" { "full".to_string() } else { x.second().to_string() })).collect();
                            break;
                        }
                    }
                    for np in n.nameparts() {
                        let v = match pnun.get(&np).map(String::as_str).unwrap_or("none") {
                            "none" => 0,
                            "init" => 1,
                            "full" => 2,
                            _ => 0,
                        };
                        dl.nd_mut(nl.id, n.id).unparts.insert(np, v);
                    }
                }
            }
        }
    }
}

/// `check_list_filter`.
fn check_list_filter(t: &str, fs: &str, be: &Entry) -> bool {
    let l = crate::unicode::lc(fs);
    match t {
        "type" => be.entrytype() == l,
        "nottype" => be.entrytype() != l,
        "subtype" => be.exists("entrysubtype") && be.get_str("entrysubtype") == l,
        "notsubtype" => !(be.exists("entrysubtype") && be.get_str("entrysubtype") == l),
        "keyword" => be.has_keyword(fs),
        "notkeyword" => !be.has_keyword(fs),
        "field" => be.exists(fs),
        "notfield" => !be.exists(fs),
        _ => true,
    }
}

/// See [`Biber::labelname_uns`].
struct NameUns {
    first: Vec<String>,
    second: Vec<String>,
    stop: Option<usize>,
}
