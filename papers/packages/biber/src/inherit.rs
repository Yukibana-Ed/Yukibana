//! Inter-entry data: crossref/xref counting and inclusion
//! (`calculate_interentry`), crossref inheritance (`process_interentry`,
//! `Biber::Entry::inherit_from`) and XDATA resolution (`resolve_xdata`).
//! Owner area: "crossref" and "xdata" (see ARCHITECTURE.md).

use crate::fxhash::HashSet;

use crate::biber::{Biber, Fatal};
use crate::entry::{Entry, Value};
use crate::version::Behaviour;

/// The date part suffixes `date_fields_exist` and `delete_date_fields`
/// look at (`season` in place of `yeardivision` before 2.17).
fn dateparts(b: &Behaviour) -> [&'static str; 8] {
    ["year", "month", "day", "hour", "minute", "second", if b.season_dateparts { "season" } else { "yeardivision" }, "timezone"]
}

/// Derived date fields that crossref inheritance (`clone` false) or
/// entry cloning (`clone` true) copies from the source entry.
fn derived_date_suffixes(b: &Behaviour, clone: bool) -> [&'static str; 12] {
    let (yd, eyd) = if b.season_dateparts { ("season", "endseason") } else { ("yeardivision", "endyeardivision") };
    // Entry::clone lists `yeardivision` twice before 2.24.
    let eyd = if clone && !b.yeardivision_fixes { yd } else { eyd };
    [
        "dateunspecified",
        "datesplit",
        "datejulian",
        "enddatejulian",
        "dateapproximate",
        "enddateapproximate",
        "dateuncertain",
        "enddateuncertain",
        yd,
        eyd,
        "era",
        "endera",
    ]
}

/// The date type of a date part field: `field` with
/// `(?:end)?(?:year|month|…)$` removed.
fn datepart_type<'f>(b: &Behaviour, field: &'f str) -> &'f str {
    for dp in dateparts(b) {
        if let Some(t) = field.strip_suffix(dp) {
            return t.strip_suffix("end").unwrap_or(t);
        }
    }
    field
}

/// `date_fields_exist`: whether the entry has any data part of the date
/// that `field` (a date part) belongs to.
fn date_fields_exist(b: &Behaviour, be: &Entry, field: &str) -> bool {
    let t = datepart_type(b, field);
    dateparts(b).iter().any(|dp| be.datafields.contains_key(&format!("{t}{dp}")) || be.datafields.contains_key(&format!("{t}end{dp}")))
}

/// `delete_date_fields`: remove every data part of the date `field` belongs to.
fn delete_date_fields(b: &Behaviour, be: &mut Entry, field: &str) {
    let t = datepart_type(b, field).to_string();
    for dp in dateparts(b) {
        be.datafields.remove(&format!("{t}{dp}"));
        be.datafields.remove(&format!("{t}end{dp}"));
    }
}

impl Biber<'_> {
    /// `inherited_value`: a copy of `v` for another entry. Name lists and
    /// names get fresh ids, as `Biber::Entry::Names::clone` does, so that
    /// uniqueness data never aliases between entries.
    ///
    /// Before 2.24 the value is shared with the parent
    /// (`shared_inherited_values`): the copy keeps the ids, so uniqueness
    /// data recorded for the parent's names shows in the child too.
    pub fn inherited_value(&mut self, v: &Value) -> Value {
        if self.version.behaviour().shared_inherited_values {
            return v.clone();
        }
        match v {
            Value::Names(n) => {
                let mut n = n.clone();
                n.id = self.new_id();
                for name in n.names.iter_mut() {
                    name.id = self.new_id();
                }
                Value::Names(n)
            }
            other => other.clone(),
        }
    }

    /// `Biber::Annotation->inherit_annotations` for a whole field: the
    /// target field's annotations become a copy of the source field's.
    fn inherit_field_annotations(&mut self, source: &str, target: &str, sf: &str, tf: &str) {
        if !self.version.behaviour().inherit_annotations {
            return;
        }
        for scope in ["field", "item", "part"] {
            let Some(src) = self.annotations.get(scope).and_then(|m| m.get(source)).and_then(|m| m.get(sf)).cloned() else { continue };
            self.annotations.entry(scope.to_string()).or_default().entry(target.to_string()).or_default().insert(tf.to_string(), src);
        }
    }

    /// `inherit_annotations` for one item of a list field: copy the source
    /// item's item and part annotations to the target position.
    fn inherit_item_annotations(&mut self, source: &str, target: &str, sf: &str, tf: &str, si: usize, ti: usize) {
        if !self.version.behaviour().inherit_annotations {
            return;
        }
        let (si, ti) = (si.to_string(), ti.to_string());
        for scope in ["item", "part"] {
            let Some(src) = self.annotations.get(scope).and_then(|m| m.get(source)).and_then(|m| m.get(sf)).cloned() else { continue };
            let tgt = self.annotations.entry(scope.to_string()).or_default().entry(target.to_string()).or_default().entry(tf.to_string()).or_default();
            for (name, items) in src {
                let t = tgt.entry(name).or_default();
                if let Some(v) = items.get(&si) {
                    t.insert(ti.clone(), v.clone());
                }
            }
        }
    }

    /// `calculate_interentry`: count the crossref/xref parents of cited
    /// entries and promote parents referenced at least `mincrossrefs` /
    /// `minxrefs` times to cited entries (flagged `crossrefsource` /
    /// `xrefsource` unless cited directly).
    ///
    /// Biber walks its counters in Perl hash order; this walks them sorted,
    /// which only changes the order in which promoted keys join the citekeys.
    pub(crate) fn calculate_interentry(&mut self) {
        let keys: Vec<String> = self.section().get_citekeys().to_vec();
        for k in &keys {
            let Some(be) = self.section().bibentry(k) else { continue };
            let cr = be.get_str("crossref").to_string();
            let xr = be.get_str("xref").to_string();
            if !cr.is_empty() && cr != "0" && self.section().bibentry(&cr).is_some() {
                *self.cfg.state.crossrefkeys.entry(cr).or_insert(0) += 1;
            }
            if !xr.is_empty() && xr != "0" {
                if self.cfg.gets("output_format") == "dot" {
                    self.graph.xref.insert(k.clone(), xr.clone());
                }
                *self.cfg.state.xrefkeys.entry(xr).or_insert(0) += 1;
            }
        }
        let mincr = crate::utils::perl_num(self.cfg.gets("mincrossrefs")) as i64;
        let crk: Vec<(String, i64)> = self.cfg.state.crossrefkeys.iter().map(|(k, v)| (k.clone(), *v)).collect();
        for (k, n) in crk {
            if n >= mincr {
                if !self.section().has_citekey(&k) {
                    if let Some(be) = self.section_mut().bibentry_mut(&k) {
                        be.set_field("crossrefsource", Value::Str("1".into()));
                    }
                }
                self.section_mut().add_citekeys(&[k]);
            }
        }
        let minxr = crate::utils::perl_num(self.cfg.gets("minxrefs")) as i64;
        let xrk: Vec<(String, i64)> = self.cfg.state.xrefkeys.iter().map(|(k, v)| (k.clone(), *v)).collect();
        for (k, n) in xrk {
            if n >= minxr {
                if !self.section().has_citekey(&k) {
                    if let Some(be) = self.section_mut().bibentry_mut(&k) {
                        be.set_field("xrefsource", Value::Str("1".into()));
                    }
                }
                self.section_mut().add_citekeys(&[k]);
            }
        }
    }

    /// `process_interentry`: crossref inheritance for every cited entry
    /// (skipped in tool mode unless `output_resolve_crossrefs`).
    pub(crate) fn process_interentry(&mut self) -> Result<(), Fatal> {
        if self.cfg.flag("tool") && !self.cfg.flag("output_resolve_crossrefs") {
            return Ok(());
        }
        let keys: Vec<String> = self.section().get_citekeys().to_vec();
        for k in keys {
            let Some(be) = self.section().bibentry(&k) else { continue };
            let cr = be.get_str("crossref").to_string();
            if cr.is_empty() || cr == "0" {
                continue;
            }
            let ck = be.citekey().to_string();
            if self.cfg.get_inheritance("crossref", &cr, &ck) {
                continue;
            }
            if self.section().bibentry(&cr).is_none() {
                self.warn_key(&format!("Cannot inherit from crossref key '{}' - does it exist?", cr), &k);
            } else {
                self.inherit_from(&k, &cr)?;
            }
        }
        Ok(())
    }

    /// `Biber::Entry::inherit_from`: entry `target` takes fields from
    /// `source` following the .bcf inheritance rules (cascading through the
    /// parent's own crossref first). Logs an ERROR on circular inheritance.
    fn inherit_from(&mut self, target: &str, source: &str) -> Result<(), Fatal> {
        let secnum = self.cur_secnum();
        let (Some(tbe), Some(pbe)) = (self.section().bibentry(target), self.section().bibentry(source)) else { return Ok(()) };
        let target_key = tbe.citekey().to_string();
        let source_key = pbe.citekey().to_string();
        self.cfg.set_inheritance("crossref", &source_key, &target_key);
        if !self.cfg.is_inheritance_path("crossref", &target_key, &source_key) {
            let pp = self.section().bibentry(source).map(|p| p.get_str("crossref").to_string()).unwrap_or_default();
            if !pp.is_empty() && pp != "0" && self.section().bibentry(&pp).is_some() {
                self.inherit_from(source, &pp)?;
            }
        } else {
            self.error(&format!("Circular inheritance between '{}'<->'{}'", source_key, target_key))?;
        }

        let parent = match self.section().bibentry(source) {
            Some(p) => p.clone(),
            None => return Ok(()),
        };
        let bee = self.section().bibentry(target).map(|b| b.entrytype().to_string()).unwrap_or_default();
        let parenttype = parent.entrytype().to_string();
        let inh = self.cfg.inheritance.clone();
        let mut inherit_all = inh.inherit_all.clone().unwrap_or_default();
        let mut override_target = inh.override_target.clone().unwrap_or_default();
        let dignore = inh.ignore.clone();
        let matches = |s: &str, t: &str| (s == "*" || s == parenttype) && (t == "*" || t == bee);
        for (s, t, ia, ot) in &inh.default_pairs {
            if matches(s, t) {
                if let Some(ia) = ia.as_ref().filter(|v| !v.is_empty() && *v != "0") {
                    inherit_all = ia.clone();
                }
                if let Some(ot) = ot.as_ref().filter(|v| !v.is_empty() && *v != "0") {
                    override_target = ot.clone();
                }
            }
        }

        let niset: Option<Vec<String>> = {
            let n = self.cfg.blx_str(Some(&secnum), "noinherit", None, Some(&target_key));
            if n.is_empty() { None } else { Some(self.dfs_get(&n).unwrap_or_default()) }
        };

        let mut processed: HashSet<String> = HashSet::default();
        for rule in &inh.rules {
            for (s, t) in &rule.type_pairs {
                if !matches(s, t) {
                    continue;
                }
                for f in &rule.fields {
                    if let (Some(ni), Some(ft)) = (&niset, &f.target) {
                        if ni.iter().any(|x| x == ft) {
                            continue;
                        }
                    }
                    if !parent.exists(&f.source) {
                        continue;
                    }
                    processed.insert(f.source.clone());
                    let fot = f.override_target.clone().unwrap_or_else(|| "false".into());
                    if f.skip.as_deref().is_some_and(|v| !v.is_empty() && v != "0") {
                        continue;
                    }
                    let tf = f.target.clone().unwrap_or_default();
                    let texists = self.section().bibentry(target).is_some_and(|b| b.exists(&tf));
                    if !texists || fot == "true" {
                        let Some(pv) = parent.get(&f.source) else { continue };
                        let v = self.inherited_value(pv);
                        if let Some(b) = self.section_mut().bibentry_mut(target) {
                            b.set_datafield(&tf, v);
                        }
                        self.inherit_field_annotations(&source_key, &target_key, &f.source, &tf);
                        self.cfg.add_uniq_ignore(&target_key, &tf, dignore.as_deref());
                        if self.cfg.gets("output_format") == "dot" {
                            self.graph.inherit("crossref", &source_key, &target_key, &f.source, &tf);
                        }
                    }
                }
            }
        }

        if inherit_all == "true" {
            let dmh_datefields = self.dm.helpers.datefields.clone();
            let dmh_dateparts = self.dm.helpers.dateparts.clone();
            let mut fields: Vec<String> = Vec::new();
            let mut removed_dates: HashSet<String> = HashSet::default();
            let beh = self.version.behaviour();
            for field in parent.datafield_names() {
                if dmh_dateparts.iter().any(|d| *d == field) {
                    let t = datepart_type(beh, &field).to_string();
                    let child_split = self.section().bibentry(target).is_some_and(|b| b.truthy(&format!("{t}datesplit")));
                    if parent.truthy(&format!("{t}datesplit")) && child_split {
                        let exists = self.section().bibentry(target).is_some_and(|b| date_fields_exist(beh, b, &field));
                        if exists {
                            if override_target == "true" {
                                if let Some(b) = self.section_mut().bibentry_mut(target) {
                                    delete_date_fields(beh, b, &field);
                                }
                            } else {
                                removed_dates.insert(t);
                                continue;
                            }
                        }
                    }
                }
                fields.push(field);
            }
            for datefield in &dmh_datefields {
                let df = datefield.strip_suffix("date").unwrap_or(datefield);
                if removed_dates.contains(df) {
                    continue;
                }
                for dsf in derived_date_suffixes(self.version.behaviour(), false) {
                    let k = format!("{df}{dsf}");
                    if let Some(ds) = parent.derived.get(&k).filter(|v| v.truthy()).cloned() {
                        if let Some(b) = self.section_mut().bibentry_mut(target) {
                            b.derived.insert(k, ds);
                        }
                    }
                }
            }
            for field in fields {
                if let Some(ni) = &niset {
                    if ni.iter().any(|x| *x == field) {
                        continue;
                    }
                }
                if processed.contains(&field) {
                    continue;
                }
                let texists = self.section().bibentry(target).is_some_and(|b| b.exists(&field));
                if !texists || override_target == "true" {
                    let Some(pv) = parent.get(&field) else { continue };
                    let v = self.inherited_value(pv);
                    if let Some(b) = self.section_mut().bibentry_mut(target) {
                        b.set_datafield(&field, v);
                    }
                    self.inherit_field_annotations(&source_key, &target_key, &field, &field);
                    self.cfg.add_uniq_ignore(&target_key, &field, dignore.as_deref());
                    if self.cfg.gets("output_format") == "dot" {
                        self.graph.inherit("crossref", &source_key, &target_key, &field, &field);
                    }
                }
            }
        }

        let dmh_datefields = self.dm.helpers.datefields.clone();
        for datefield in &dmh_datefields {
            let df = datefield.strip_suffix("date").unwrap_or(datefield);
            let k = format!("{df}datesplit");
            if let Some(ds) = parent.get(&k).filter(|v| v.truthy()).cloned() {
                if let Some(b) = self.section_mut().bibentry_mut(target) {
                    b.set_field(&k, ds);
                }
            }
        }
        Ok(())
    }

    /// `resolve_xdata`: resolve the XDATA references of every entry in the
    /// section (skipped in tool mode unless `output_resolve_xdata`).
    ///
    /// Biber walks the entries in Perl hash order; this walks them sorted by
    /// key, which can only change the order of warnings.
    pub(crate) fn resolve_xdata(&mut self) -> Result<(), Fatal> {
        if self.cfg.flag("tool") && !self.cfg.flag("output_resolve_xdata") {
            return Ok(());
        }
        let mut keys: Vec<String> = self.section().bibentries.keys().cloned().collect();
        keys.sort();
        for k in keys {
            let Some(be) = self.section().bibentry(&k) else { continue };
            if be.entrytype() == "xdata" || be.xdatarefs.is_empty() {
                continue;
            }
            self.resolve_entry_xdata(&k)?;
        }
        Ok(())
    }

    /// `Biber::Entry::resolve_xdata` for the entry `key`: whole-entry and
    /// granular XDATA references, recursing into XDATA entries that have
    /// references of their own. Logs an ERROR on circular XDATA.
    fn resolve_entry_xdata(&mut self, key: &str) -> Result<(), Fatal> {
        let secnum = self.cur_secnum();
        let Some(be) = self.section().bibentry(key) else { return Ok(()) };
        if be.xdata_resolved && self.version.behaviour().xdata_resolve_once {
            return Ok(());
        }
        let entry_key = be.citekey().to_string();
        let bee = be.entrytype().to_string();
        let mut xdata = be.xdatarefs.clone();

        for xdatum in xdata.iter_mut() {
            for xdref in xdatum.xdataentries.clone() {
                let Some(xbe) = self.section().bibentry(&xdref) else {
                    self.warn_key(&format!("{} entry '{}' references XDATA entry '{}' which does not exist, not resolving (section {})", bee, entry_key, xdref, secnum), key);
                    xdatum.resolved = false;
                    continue;
                };
                if xbe.entrytype() != "xdata" {
                    self.warn_key(
                        &format!("{} entry '{}' references XDATA entry '{}' which is not an XDATA entry, not resolving (section {})", bee, entry_key, xdref, secnum),
                        key,
                    );
                    xdatum.resolved = false;
                    continue;
                }
                self.cfg.set_inheritance("xdata", &xdref, &entry_key);
                if self.cfg.is_inheritance_path("xdata", &entry_key, &xdref) {
                    self.error(&format!("Circular XDATA inheritance between '{}'<->'{}'", xdref, entry_key))?;
                    continue;
                }
                if self.section().bibentry(&xdref).is_some_and(|x| !x.xdatarefs.is_empty()) {
                    self.resolve_entry_xdata(&xdref)?;
                }
                let Some(xentry) = self.section().bibentry(&xdref).cloned() else { continue };
                let xkey = xentry.citekey().to_string();

                let Some(xdatafield) = xdatum.xdatafield.clone() else {
                    for field in xentry.datafield_names() {
                        if field == "ids" {
                            continue;
                        }
                        let Some(xv) = xentry.get(&field) else { continue };
                        let v = self.inherited_value(xv);
                        if let Some(b) = self.section_mut().bibentry_mut(key) {
                            b.set_datafield(&field, v);
                        }
                        self.inherit_field_annotations(&xkey, &entry_key, &field, &field);
                        if self.cfg.gets("output_format") == "dot" {
                            self.graph.inherit("xdata", &xkey, &entry_key, &field, &field);
                        }
                    }
                    xdatum.resolved = true;
                    continue;
                };

                let reffield = xdatum.reffield.clone();
                let refposition = xdatum.refposition;
                let same = self.dm.get_fieldtype(&reffield) == self.dm.get_fieldtype(&xdatafield) && self.dm.get_datatype(&reffield) == self.dm.get_datatype(&xdatafield);
                if !same {
                    self.warn_key(
                        &format!(
                            "Field '{}' in {} entry '{}' which xdata references field '{}' in entry '{}' are not the same types, not resolving (section {})",
                            reffield, bee, entry_key, xdatafield, xdref, secnum
                        ),
                        key,
                    );
                    xdatum.resolved = false;
                    continue;
                }
                if !xentry.truthy(&xdatafield) {
                    self.warn_key(
                        &format!(
                            "Field '{}' in {} entry '{}' references XDATA field '{}' in entry '{}' and this field does not exist, not resolving (section {})",
                            reffield, bee, entry_key, xdatafield, xdref, secnum
                        ),
                        key,
                    );
                    xdatum.resolved = false;
                    continue;
                }
                let nopos = || {
                    format!(
                        "Field '{}' in {} entry '{}' references field '{}' position {} in entry '{}' and this position does not exist, not resolving (section {})",
                        reffield, bee, entry_key, xdatafield, xdatum.xdataposition, xdref, secnum
                    )
                };
                let xpos = xdatum.xdataposition.clone();
                if self.dm.field_is_type("list", "name", &reffield) {
                    let Some(src) = xentry.get_names(&xdatafield).cloned() else { continue };
                    if xpos == "*" {
                        let shared = self.version.behaviour().shared_inherited_values;
                        let mut ins = Vec::new();
                        for n in &src.names {
                            let mut n = n.clone();
                            if !shared {
                                n.id = self.new_id();
                            }
                            ins.push(n);
                        }
                        if let Some(Value::Names(t)) = self.section_mut().bibentry_mut(key).and_then(|b| b.datafields.get_mut(&reffield)) {
                            let at = (refposition - 1).min(t.names.len());
                            let end = (at + 1).min(t.names.len());
                            t.names.splice(at..end, ins);
                            if shared {
                                // `for ($i=0; $i<$#namelist; $i++) {set_index($i)}`: 0-based, last name untouched
                                let last = t.names.len().saturating_sub(1);
                                for (i, n) in t.names.iter_mut().enumerate().take(last) {
                                    n.index = i;
                                }
                            } else {
                                for (i, n) in t.names.iter_mut().enumerate() {
                                    n.index = i + 1;
                                }
                            }
                        }
                        for i in 1..=src.count() {
                            self.inherit_item_annotations(&xkey, &entry_key, &xdatafield, &reffield, i, refposition + i - 1);
                        }
                    } else {
                        let p: usize = xpos.parse().unwrap_or(0);
                        let idx = if p == 0 { 0 } else { p - 1 };
                        if idx >= src.count() {
                            let m = nopos();
                            self.warn_key(&m, key);
                            xdatum.resolved = false;
                            continue;
                        }
                        let size = src.count();
                        let mut n = src.names[if p > size { size - 1 } else { p.saturating_sub(1) }].clone();
                        if self.version.behaviour().shared_inherited_values {
                            // `set_index($position-1)` on the shared name
                            n.index = refposition.saturating_sub(1);
                        } else {
                            n.id = self.new_id();
                            n.index = refposition;
                        }
                        if let Some(Value::Names(t)) = self.section_mut().bibentry_mut(key).and_then(|b| b.datafields.get_mut(&reffield)) {
                            if refposition >= 1 && refposition - 1 < t.names.len() {
                                t.names[refposition - 1] = n;
                            }
                        }
                        self.inherit_item_annotations(&xkey, &entry_key, &xdatafield, &reffield, p, refposition);
                    }
                } else if self.dm.field_is_fieldtype("list", &reffield) || self.dm.get_fieldformat(&reffield).unwrap_or("") == "xsv" {
                    let Some(src) = xentry.get_list(&xdatafield).cloned() else { continue };
                    if xpos == "*" {
                        if let Some(Value::List(t)) = self.section_mut().bibentry_mut(key).and_then(|b| b.datafields.get_mut(&reffield)) {
                            let at = (refposition - 1).min(t.len());
                            let end = (at + 1).min(t.len());
                            t.splice(at..end, src.iter().cloned());
                        }
                        for i in 1..=src.len() {
                            self.inherit_item_annotations(&xkey, &entry_key, &xdatafield, &reffield, i, refposition + i - 1);
                        }
                    } else {
                        let p: usize = xpos.parse().unwrap_or(0);
                        let item = if p >= 1 { src.get(p - 1).cloned() } else { src.last().cloned() };
                        let Some(item) = item.filter(|s| !s.is_empty() && s != "0") else {
                            let m = nopos();
                            self.warn_key(&m, key);
                            xdatum.resolved = false;
                            continue;
                        };
                        // Before 2.20 the item copied was the one at the target's position
                        let item = if self.version.behaviour().xdata_list_item_at_target { src.get(refposition.wrapping_sub(1)).cloned().unwrap_or_default() } else { item };
                        if let Some(Value::List(t)) = self.section_mut().bibentry_mut(key).and_then(|b| b.datafields.get_mut(&reffield)) {
                            if refposition >= 1 {
                                while t.len() < refposition {
                                    t.push(String::new());
                                }
                                t[refposition - 1] = item;
                            }
                        }
                        self.inherit_item_annotations(&xkey, &entry_key, &xdatafield, &reffield, p, refposition);
                    }
                } else {
                    let Some(xv) = xentry.get(&xdatafield) else { continue };
                    let v = self.inherited_value(xv);
                    if let Some(b) = self.section_mut().bibentry_mut(key) {
                        b.set_datafield(&reffield, v);
                    }
                    self.inherit_field_annotations(&xkey, &entry_key, &xdatafield, &reffield);
                }
                xdatum.resolved = true;
            }
        }
        if let Some(b) = self.section_mut().bibentry_mut(key) {
            b.xdatarefs = xdata;
            b.xdata_resolved = true;
        }
        Ok(())
    }

    /// `Biber::Entry::clone`: a copy of entry `key` under `newkey`, with
    /// fresh name ids, its derived date fields, its annotations, and
    /// `clonesourcekey` set to `key`.
    fn clone_entry(&mut self, key: &str, newkey: &str) -> Option<Entry> {
        let src = self.section().bibentry(key)?.clone();
        let mut new = Entry::default();
        for (k, v) in &src.datafields {
            let v = self.inherited_value(v);
            new.datafields.insert(k.clone(), v);
        }
        new.xdatarefs = src.xdatarefs.clone();
        new.rawdata = src.rawdata.clone();
        for datefield in self.dm.helpers.datefields.clone() {
            let df = datefield.strip_suffix("date").unwrap_or(&datefield).to_string();
            for dsf in derived_date_suffixes(self.version.behaviour(), true) {
                let k = format!("{df}{dsf}");
                if let Some(ds) = src.derived.get(&k).filter(|v| v.truthy()) {
                    new.derived.insert(k, ds.clone());
                }
            }
        }
        let sk = src.citekey().to_string();
        for scope in ["field", "item", "part", "names"] {
            if let Some(a) = self.annotations.get(scope).and_then(|m| m.get(&sk)).cloned() {
                self.annotations.entry(scope.to_string()).or_default().insert(newkey.to_string(), a);
            }
        }
        for f in ["entrytype", "datatype"] {
            if let Some(v) = src.derived.get(f) {
                new.derived.insert(f.to_string(), v.clone());
            }
        }
        new.set_field("citekey", Value::Str(newkey.to_string()));
        new.set_field("clonesourcekey", Value::Str(sk));
        Some(new)
    }

    /// `Biber::Entry::relclone`: for each key in entry `key`'s `related`
    /// field, make (once per section) a clone keyed by the MD5 of the
    /// related key, give it the related options (or `skipbib`, `skiplab`,
    /// `skipbiblist`, `uniquename=false`, `uniquelist=false` merged with
    /// its own options), recurse into it, then point `related` at the clones
    /// and add them to the citekeys.
    pub(crate) fn relclone(&mut self, key: &str) {
        let secnum = self.cur_secnum();
        let Some(be) = self.section().bibentry(key) else { return };
        let Some(relkeys) = be.get_list("related").cloned() else { return };
        let relopts_field = be.get_list("relatedoptions").cloned();
        let mut clonekeys = Vec::new();
        for relkey in relkeys {
            let relkey = self.section().citekey_alias.get(&relkey).cloned().unwrap_or(relkey);
            if let Some(ck) = self.section().keytorelclone.get(&relkey).cloned() {
                if self.cfg.gets("output_format") == "dot" {
                    self.graph.related(&ck, &relkey, key);
                }
                clonekeys.push(ck);
                continue;
            }
            let clonekey = crate::utils::md5_hex(&relkey);
            let Some(mut clone) = self.clone_entry(&relkey, &clonekey) else { continue };
            clonekeys.push(clonekey.clone());
            let relopts = match &relopts_field {
                Some(ro) => {
                    let ro = if self.section().has_citekey(&relkey) { merge_entry_options(Some(ro), Some(&["skipbib".to_string(), "skipbiblist".to_string()])) } else { ro.clone() };
                    ro
                }
                None => {
                    let base: Vec<String> = ["skipbib", "skiplab", "skipbiblist", "uniquename=false", "uniquelist=false"].iter().map(|s| s.to_string()).collect();
                    let own = self.section().bibentry(&relkey).and_then(|b| b.get_list("options")).cloned();
                    merge_entry_options(Some(&base), own.as_deref())
                }
            };
            self.process_entry_options(&clonekey, &relopts, &secnum);
            clone.set_datafield("options", Value::List(relopts));
            self.section_mut().bibentries.insert(clonekey.clone(), clone);
            self.section_mut().keytorelclone.insert(relkey.clone(), clonekey.clone());
            self.section_mut().relclonetokey.insert(clonekey.clone(), relkey.clone());
            if self.cfg.gets("output_format") == "dot" {
                self.graph.related(&clonekey, &relkey, key);
            }
            self.relclone(&clonekey);
        }
        self.section_mut().add_citekeys(&clonekeys);
        if let Some(b) = self.section_mut().bibentry_mut(key) {
            b.set_datafield("related", Value::List(clonekeys));
        }
    }
}

/// `merge_entry_options`: `opts` with any option also named in
/// `overrides` replaced by the override, followed by the overrides that
/// replaced nothing.
pub fn merge_entry_options(opts: Option<&Vec<String>>, overrides: Option<&[String]>) -> Vec<String> {
    let (Some(opts), Some(ovs)) = (opts, overrides) else {
        return opts.cloned().or_else(|| overrides.map(<[String]>::to_vec)).unwrap_or_default();
    };
    let name = |o: &str| o.split('=').next().unwrap_or("").to_string();
    let mut merged = Vec::new();
    let mut used: Vec<String> = Vec::new();
    for ov in opts {
        if let Some(oov) = ovs.iter().find(|oov| name(oov) == name(ov)) {
            merged.push(oov.clone());
            used.push(oov.clone());
        } else {
            merged.push(ov.clone());
        }
    }
    for oov in ovs {
        if !used.contains(oov) {
            merged.push(oov.clone());
        }
    }
    merged
}
