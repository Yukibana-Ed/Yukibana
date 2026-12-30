//! `validate_datamodel` and the constraint checks of Biber::DataModel
//! (`check_mandatory_constraints`, `check_conditional_constraints`,
//! `check_datatypes`, `check_data_constraints`).

use crate::biber::{Biber, Fatal};
use crate::datamodel::{DataModel, Mandatory};
use crate::entry::{Entry, Value};
use crate::input::unicode_num;
use crate::utils::{looks_like_number, perl_num};

/// The year divisions of ISO 8601-2 (`%YEARDIVISIONS` values).
const YEARDIVISIONS: &[&str] = &[
    "spring", "summer", "autumn", "winter", "springN", "summerN", "autumnN", "winterN", "springS", "summerS", "autumnS", "winterS", "Q1", "Q2", "Q3", "Q4", "QD1", "QD2", "QD3", "S1",
    "S2",
];

/// `$DM_DATATYPES{$dt}->($v, $f)`.
fn datatype_ok(dt: &str, v: &Value, f: &str) -> bool {
    match dt {
        "integer" => v.as_str().is_some_and(|s| looks_like_number(&unicode_num(s.strip_prefix('-').unwrap_or(s)))),
        "name" => matches!(v, Value::Names(_)),
        "range" | "list" => matches!(v, Value::List(_) | Value::Range(_)),
        "datepart" => {
            let Some(s) = v.as_str() else { return false };
            if f.ends_with("timezone") {
                s == "Z" || crate::regex::PerlRegex::new(r"^[+-]\d\d(?:\\bibtzminsep\s)?(?:\d\d)?$").is_ok_and(|r| r.is_match(s))
            } else if f.ends_with("season") {
                ["winter", "spring", "summer", "autumn"].iter().any(|x| s.contains(x))
            } else if f.ends_with("yeardivision") {
                YEARDIVISIONS.contains(&s)
            } else {
                looks_like_number(&unicode_num(s.strip_prefix('-').unwrap_or(s)))
            }
        }
        "isbn" => v.as_str().is_some_and(crate::isbn::is_good),
        "issn" => v.as_str().is_some_and(crate::isbn::issn_is_good),
        "ismn" => v.as_str().is_some_and(crate::isbn::ismn_is_good),
        _ => matches!(v, Value::Str(_)),
    }
}

/// Perl truthiness of `get_field`.
fn truthy(v: Option<&Value>) -> bool {
    v.is_some_and(Value::truthy)
}

/// The values a data constraint checks: a list field's items, or the scalar.
fn items(dm: &DataModel, f: &str, v: &Value) -> Vec<String> {
    match v {
        Value::List(l) if dm.get_fieldtype(f) == Some("list") => l.clone(),
        Value::Str(s) => vec![s.clone()],
        _ => vec![String::new()],
    }
}

/// The checks of one entry; returns the warnings in biber's order and may
/// delete fields from the entry as biber does.
pub fn check_entry(dm: &DataModel, be: &mut Entry, ds: &str) -> Vec<String> {
    let mut w = Vec::new();
    let key = be.citekey().to_string();
    let bee = be.entrytype().to_string();
    let mut et = bee.clone();
    if !dm.is_entrytype(&et) {
        w.push(format!("Datamodel: {} entry '{}' ({}): Invalid entry type '{}' - defaulting to 'misc'", bee, key, ds, et));
        be.set_field("entrytype", Value::Str("misc".into()));
        et = "misc".into();
    }
    if et != "xdata" && et != "set" {
        for ef in be.datafield_names() {
            if !dm.is_field_for_entrytype(&et, &ef) {
                w.push(format!("Datamodel: {} entry '{}' ({}): Invalid field '{}' for entrytype '{}'", bee, key, ds, ef, et));
            }
        }
    }
    let Some(info) = dm.entrytypes.get(&et) else { return w };
    // mandatory
    for c in &info.mandatory {
        match c {
            Mandatory::Xor(fs) => {
                let mut flag = false;
                for of in fs {
                    if be.exists(of) && !(of == "date" && truthy(be.get("datesplit"))) {
                        if flag {
                            w.push(format!("Datamodel: {} entry '{}' ({}): Mandatory fields - only one of '{}' must be defined - ignoring field '{}'", et, key, ds, fs.join(", "), of));
                            be.del_field(of);
                        }
                        flag = true;
                    }
                }
                if !flag {
                    w.push(format!("Datamodel: {} entry '{}' ({}): Missing mandatory field - one of '{}' must be defined", et, key, ds, fs.join(", ")));
                }
            }
            Mandatory::Or(fs) => {
                if !fs.iter().any(|f| be.exists(f)) {
                    w.push(format!("Datamodel: {} entry '{}' ({}): Missing mandatory field - one of '{}' must be defined", et, key, ds, fs.join(", ")));
                }
            }
            Mandatory::Field(f) => {
                if !be.exists(f) {
                    w.push(format!("Datamodel: {} entry '{}' ({}): Missing mandatory field '{}'", et, key, ds, f));
                }
            }
        }
    }
    // conditional
    for c in &info.conditional {
        let (aq, afs, cq, cfs) = (&c.antecedent_quant, &c.antecedent, &c.consequent_quant, &c.consequent);
        let actual_afs = afs.iter().filter(|f| be.exists(f)).count();
        match aq.as_str() {
            "all" if afs.len() != actual_afs => continue,
            "none" if actual_afs > 0 => continue,
            "one" if actual_afs == 0 => continue,
            _ => {}
        }
        let actual_cfs: Vec<String> = cfs.iter().filter(|f| be.exists(f)).cloned().collect();
        let violation = |list: &[String], tail: &str| {
            format!("Datamodel: {} entry '{}' ({}): Constraint violation - {} of fields ({}) must exist when {} of fields ({}) exist{}", et, key, ds, cq, list.join(", "), aq, afs.join(", "), tail)
        };
        match cq.as_str() {
            "all" if cfs.len() != actual_cfs.len() => w.push(violation(cfs, "")),
            "none" if !actual_cfs.is_empty() => {
                w.push(violation(&actual_cfs, ". Ignoring them."));
                for f in &actual_cfs {
                    be.del_field(f);
                }
            }
            "one" if actual_cfs.is_empty() => w.push(violation(cfs, "")),
            _ => {}
        }
    }
    // datatypes
    let mut fields: Vec<String> = be.datafields.keys().chain(be.derived.keys()).cloned().collect();
    fields.sort();
    fields.dedup();
    for f in fields {
        let Some(fdt) = dm.get_datatype(&f) else { continue };
        let Some(fv) = be.get(&f) else { continue };
        let fft = dm.get_fieldtype(&f).unwrap_or("");
        let ffmt = dm.get_fieldformat(&f).unwrap_or("");
        let dt = if (fft == "list" && fdt != "name") || ffmt == "xsv" { "list" } else { fdt };
        if dm.field_is_nullok(&f) && fv.as_str() == Some("") {
            continue;
        }
        if !datatype_ok(dt, fv, &f) {
            w.push(format!("Datamodel: {} entry '{}' ({}): Invalid value of field '{}' must be datatype '{}' - ignoring field", et, key, ds, f, fdt));
            be.del_field(&f);
        }
    }
    // data constraints
    for c in &info.data {
        let cdt = c.datatype.as_deref().unwrap_or("");
        match cdt {
            "isbn" | "issn" | "ismn" => {
                let label = cdt.to_uppercase();
                for f in &c.fields {
                    let Some(fv) = be.get(f).filter(|v| v.truthy()) else { continue };
                    for v in items(dm, f, fv) {
                        if !datatype_ok(cdt, &Value::Str(v), f) {
                            w.push(format!("Datamodel: {} entry '{}' ({}): Invalid {} in value of field '{}'", et, key, ds, label, f));
                        }
                    }
                }
            }
            "integer" | "datepart" => {
                for f in &c.fields {
                    let Some(fv) = be.get(f) else { continue };
                    let fvs = match fv {
                        Value::Str(s) => s.clone(),
                        _ => continue,
                    };
                    if fvs.is_empty() {
                        continue;
                    }
                    if let Some(min) = c.rangemin.as_deref().filter(|s| !s.is_empty()) {
                        if perl_num(&fvs) < perl_num(min) {
                            w.push(format!("Datamodel: {} entry '{}' ({}): Invalid value of field '{}' must be '>={}' - ignoring field", et, key, ds, f, min));
                            be.del_field(f);
                            continue;
                        }
                    }
                    if let Some(max) = c.rangemax.as_deref().filter(|s| !s.is_empty()) {
                        if perl_num(&fvs) > perl_num(max) {
                            w.push(format!("Datamodel: {} entry '{}' ({}): Invalid value of field '{}' must be '<={}' - ignoring field", et, key, ds, f, max));
                            be.del_field(f);
                            continue;
                        }
                    }
                }
            }
            "pattern" => {
                let patt = c.pattern.clone().unwrap_or_default();
                if patt.is_empty() {
                    w.push("Datamodel: Pattern constraint has no pattern!".to_string());
                }
                for f in &c.fields {
                    let Some(fv) = be.get(f).filter(|v| v.truthy()) else { continue };
                    let s = fv.as_str().unwrap_or("");
                    if crate::input::imatch(s, &patt, false, false).is_empty() {
                        w.push(format!("Datamodel: {} entry '{}' ({}): Invalid value (pattern match fails) for field '{}'", et, key, ds, f));
                    }
                }
            }
            _ => {}
        }
    }
    w
}

impl Biber<'_> {
    /// `validate_datamodel`: with `--validate-datamodel`, check every
    /// entry of the current section against the data model and warn (or,
    /// with `--dieondatamodel`, fail).
    pub fn validate_datamodel(&mut self) -> Result<(), Fatal> {
        if !self.cfg.flag("validate_datamodel") {
            return Ok(());
        }
        let die = self.cfg.flag("dieondatamodel");
        let keys: Vec<String> = self.section().get_citekeys().to_vec();
        for k in keys {
            let ds = self.section().keytods.get(&k).cloned().unwrap_or_default();
            let c = self.cur;
            let Some(mut be) = self.sections[c].bibentries.remove(&k) else { continue };
            let ws = check_entry(&self.dm, &mut be, &ds);
            let mut r = Ok(());
            for w in ws {
                if die {
                    if let Err(e) = self.error(&w) {
                        r = Err(e);
                        break;
                    }
                } else {
                    self.warn(&w, Some(&mut be));
                }
            }
            self.sections[c].bibentries.insert(k, be);
            r?;
        }
        Ok(())
    }
}
