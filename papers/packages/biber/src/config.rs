//! Biber::Config: biber options (defaults, config file, command line, .bcf)
//! and biblatex options at their scopes (global, per entry type, per entry),
//! plus the per-section state biber keeps there.

use std::collections::{BTreeMap, BTreeSet};
use crate::fxhash::{HashMap, HashSet};
use std::rc::Rc;

use crate::bcf::{
    ControlFile, Inheritance, LabelAlphaTemplate, LanPart, NhPart, OptionScopes, SortSpec, SortingNameKeyTemplate, SourceMaps, Translit, UnPart, XVal,
};
use crate::datamodel::DataModelDef;
use crate::regex::PerlRegex;
use crate::unicode::lc;

/// A biblatex option value.
#[derive(Debug, Clone)]
pub enum BlxVal {
    Str(String),
    List(Vec<XVal>),
    LabelAlpha(Rc<LabelAlphaTemplate>),
    Translit(Rc<Vec<Translit>>),
    Set(Rc<BTreeSet<String>>),
}

impl BlxVal {
    pub fn as_str(&self) -> Option<&str> {
        match self {
            BlxVal::Str(s) => Some(s),
            _ => None,
        }
    }

    /// Perl truthiness of a scalar option ("" and "0" are false).
    pub fn truthy(&self) -> bool {
        match self {
            BlxVal::Str(s) => !s.is_empty() && s != "0",
            _ => true,
        }
    }
}

/// A sorting template: locale and specification.
#[derive(Debug, Clone)]
pub struct SortingTemplate {
    pub locale: String,
    pub spec: Vec<SortSpec>,
}

/// `nosort`/`nonamestring` style option: a field (or datafield set) name and regex.
#[derive(Debug, Clone)]
pub struct NamedRegex {
    pub name: String,
    pub re: Rc<PerlRegex>,
}

#[derive(Debug, Clone, Default)]
pub struct Config {
    biber: HashMap<String, String>,
    cmdline: HashSet<String>,
    configfile: HashSet<String>,
    pub sourcemap: Option<Vec<SourceMaps>>,
    pub noinit: Vec<String>,
    pub nolabel: Vec<String>,
    pub nolabelwidthcount: Vec<String>,
    pub nosort: Vec<(String, String)>,
    pub nonamestring: Vec<(String, String)>,
    pub collate_options: BTreeMap<String, String>,
    pub dot_include: Vec<String>,
    pub configfile_datamodels: Vec<DataModelDef>,
    /// Datafield sets from config files, resolved with the .bcf's.
    pub configfile_dfs: Vec<(String, Vec<crate::bcf::DfsMember>)>,

    pub scopes: OptionScopes,
    blx_global: HashMap<String, BlxVal>,
    blx_type: HashMap<String, HashMap<String, BlxVal>>,
    blx_entry: HashMap<String, HashMap<String, HashMap<String, BlxVal>>>,

    pub labelalphanametemplate: HashMap<String, Vec<LanPart>>,
    pub uniquenametemplate: HashMap<String, Vec<UnPart>>,
    pub namehashtemplate: HashMap<String, Vec<NhPart>>,
    pub sortingnamekeytemplate: HashMap<String, SortingNameKeyTemplate>,
    pub sortingtemplate: HashMap<String, SortingTemplate>,
    pub extradatespec: Vec<Vec<String>>,
    pub inheritance: Inheritance,

    // compiled regexes (preprocess_options)
    pub noinit_re: Vec<Rc<PerlRegex>>,
    pub nolabel_re: Vec<Rc<PerlRegex>>,
    pub nolabelwidthcount_re: Vec<Rc<PerlRegex>>,
    pub nosort_re: Vec<NamedRegex>,
    pub nonamestring_re: Vec<NamedRegex>,

    pub state: State,
}

/// Per-section state kept in Biber::Config (reset by `_init`), plus key orders.
#[derive(Debug, Clone, Default)]
pub struct State {
    pub keyorder: HashMap<String, HashMap<String, i64>>,
    pub internalkeyorder: HashMap<String, HashMap<String, i64>>,
    pub crossrefkeys: BTreeMap<String, i64>,
    pub xrefkeys: BTreeMap<String, i64>,
    /// inheritance type -> source -> targets
    pub inheritance: HashMap<String, HashMap<String, BTreeSet<String>>>,
    pub uniqignore: HashMap<String, HashMap<String, Vec<String>>>,
}

/// Biber option defaults (`$CONFIG_DEFAULT_BIBER`).
const DEFAULTS: &[(&str, &str)] = &[
    ("annotation_marker", "+an"),
    ("clrmacros", "0"),
    ("graph", "0"),
    ("debug", "0"),
    ("dieondatamodel", "0"),
    ("dieonwarning", "0"),
    ("decodecharsset", "base"),
    ("fixinits", "0"),
    ("glob_datasources", "0"),
    ("input_encoding", "UTF-8"),
    ("input_format", "bibtex"),
    ("isbn10", "0"),
    ("isbn13", "0"),
    ("isbn_normalise", "0"),
    ("listsep", "and"),
    ("mincrossrefs", "2"),
    ("minxrefs", "2"),
    ("named_annotation_marker", ":"),
    ("namesep", "and"),
    ("no_bblxml_schema", "0"),
    ("no_bltxml_schema", "0"),
    ("no_default_datamodel", "0"),
    ("nodieonerror", "0"),
    ("nolog", "0"),
    ("noskipduplicates", "0"),
    ("nostdmacros", "0"),
    ("onlylog", "0"),
    ("others_string", "others"),
    ("output_align", "0"),
    ("output_all_macrodefs", "0"),
    ("output_annotation_marker", "+an"),
    ("output_named_annotation_marker", ":"),
    ("output_encoding", "UTF-8"),
    ("output_field_order", "options,abstract,names,lists,dates"),
    ("output_format", "bbl"),
    ("output_indent", "2"),
    ("output_fieldcase", "upper"),
    ("output_legacy_dates", "0"),
    ("output_listsep", "and"),
    ("output_namesep", "and"),
    ("output_no_macrodefs", "0"),
    ("output_resolve_xdata", "0"),
    ("output_resolve_crossrefs", "0"),
    ("output_resolve_sets", "0"),
    ("output_safechars", "0"),
    ("output_safecharsset", "base"),
    ("output_xdatamarker", "xdata"),
    ("output_xdatasep", "-"),
    ("output_xnamesep", "="),
    ("quiet", "0"),
    ("remove_tmp_dir", "1"),
    ("sortdebug", "0"),
    ("sortcase", "1"),
    ("sortupper", "1"),
    ("strip_comments", "0"),
    ("tool", "0"),
    ("tool_noremove_missing_dependants", "0"),
    ("trace", "0"),
    ("nouri_encode", "0"),
    ("validate_bblxml", "0"),
    ("validate_bltxml", "0"),
    ("validate_config", "0"),
    ("validate_control", "0"),
    ("validate_datamodel", "0"),
    ("winunicode", "0"),
    ("wraplines", "0"),
    ("xdatamarker", "xdata"),
    ("xdatasep", "-"),
    ("xnamesep", "="),
    ("xsvsep", r"\s*,\s*"),
];

impl Config {
    /// Defaults, as `_initopts` sets them before reading any file.
    pub fn with_defaults() -> Self {
        let mut c = Config::default();
        for (k, v) in DEFAULTS {
            c.biber.insert(k.to_string(), v.to_string());
        }
        c.collate_options.insert("level".into(), "4".into());
        c.collate_options.insert("variable".into(), "non-ignorable".into());
        c.collate_options.insert("normalization".into(), "prenormalized".into());
        c.dot_include = vec!["section".into(), "xdata".into(), "crossref".into(), "xref".into()];
        c.noinit = vec![r"\b\p{Ll}{2}\p{Pd}(?=\S)".into(), r"[\x{2bf}\x{2018}]".into()];
        c.nolabel = vec![r"[\p{Pc}\p{Ps}\p{Pe}\p{Pi}\p{Pf}\p{Po}\p{S}\p{C}]+".into()];
        c.nosort = vec![("setnames".into(), r"\A\p{L}{2}\p{Pd}(?=\S)".into()), ("setnames".into(), r"[\x{2bf}\x{2018}]".into())];
        c
    }

    /// A biber option (`getoption`), `None` if unset.
    pub fn get(&self, k: &str) -> Option<&str> {
        self.biber.get(k).map(String::as_str)
    }

    /// A biber option as a string ("" if unset).
    pub fn gets(&self, k: &str) -> &str {
        self.get(k).unwrap_or("")
    }

    /// Perl truthiness of a biber option.
    pub fn flag(&self, k: &str) -> bool {
        self.get(k).is_some_and(|v| !v.is_empty() && v != "0")
    }

    pub fn set(&mut self, k: &str, v: impl Into<String>) {
        self.biber.insert(k.to_string(), v.into());
    }

    pub fn unset(&mut self, k: &str) {
        self.biber.remove(k);
    }

    /// `setcmdlineoption`
    pub fn set_cmdline(&mut self, k: &str, v: impl Into<String>) {
        self.biber.insert(k.to_string(), v.into());
        self.cmdline.insert(k.to_string());
    }

    /// Record that a config file set an option (one that is not a plain
    /// string, like `noinit`).
    pub fn mark_configfile(&mut self, k: &str) {
        self.configfile.insert(k.to_string());
    }

    /// `setconfigfileoption`
    pub fn set_configfile(&mut self, k: &str, v: impl Into<String>) {
        let v = v.into();
        if self.scopes.optscope.contains_key(k) {
            self.blx_global.insert(k.to_string(), BlxVal::Str(v.clone()));
        }
        self.biber.insert(k.to_string(), v);
        self.configfile.insert(k.to_string());
    }

    pub fn is_explicit(&self, k: &str) -> bool {
        self.cmdline.contains(k) || self.configfile.contains(k)
    }

    pub fn is_cmdline(&self, k: &str) -> bool {
        self.cmdline.contains(k)
    }

    /// `map_boolean($opt, $val, 'tonum')`
    pub fn map_boolean_tonum(&self, opt: &str, v: &str) -> String {
        if !self.scopes.is_boolean(opt) {
            return v.to_string();
        }
        let b = lc(v);
        if crate::utils::looks_like_number(&b) {
            return b;
        }
        match b.as_str() {
            "true" => "1".into(),
            "false" => "0".into(),
            _ => String::new(),
        }
    }

    /// `map_boolean($opt, $val, 'tostring')`
    pub fn map_boolean_tostring(&self, opt: &str, v: &str) -> String {
        if !self.scopes.is_boolean(opt) {
            return v.to_string();
        }
        let b = lc(v);
        if !crate::utils::looks_like_number(&b) {
            return b;
        }
        match b.parse::<f64>() {
            Ok(x) if x == 1.0 => "true".into(),
            Ok(x) if x == 0.0 => "false".into(),
            _ => String::new(),
        }
    }

    /// `setblxoption`: scope None is global; Some(("ENTRYTYPE", t)) or
    /// Some(("ENTRY", key)) with `secnum`.
    pub fn set_blx(&mut self, secnum: Option<&str>, opt: &str, val: BlxVal, scope: Option<(&str, &str)>) {
        let val = match val {
            BlxVal::Str(s) => BlxVal::Str(self.map_boolean_tonum(opt, &s)),
            v => v,
        };
        match scope {
            None => {
                if self.scopes.has(opt, "GLOBAL") {
                    self.blx_global.insert(opt.to_string(), val);
                }
            }
            Some(("ENTRY", key)) => {
                if self.scopes.has(opt, "ENTRY") {
                    let sec = secnum.unwrap_or("\u{10FFFD}").to_string();
                    self.blx_entry.entry(key.to_string()).or_default().entry(sec).or_default().insert(opt.to_string(), val);
                }
            }
            Some((sc, sv)) => {
                if self.scopes.has(opt, sc) {
                    self.blx_type.entry(sv.to_string()).or_default().insert(opt.to_string(), val);
                }
            }
        }
    }

    /// `getblxoption(secnum, opt, entrytype, citekey)`: entry scope (when
    /// `secnum` is given), then entry type, then global.
    pub fn get_blx(&self, secnum: Option<&str>, opt: &str, entrytype: Option<&str>, citekey: Option<&str>) -> Option<&BlxVal> {
        let sec = secnum.unwrap_or("\u{10FFFD}");
        let key = citekey.unwrap_or("\u{10FFFD}");
        if self.scopes.has(opt, "ENTRY") {
            if let Some(v) = self.blx_entry.get(key).and_then(|m| m.get(sec)).and_then(|m| m.get(opt)) {
                return Some(v);
            }
        }
        if self.scopes.has(opt, "ENTRYTYPE") {
            let et = lc(entrytype.unwrap_or("\u{10FFFD}"));
            if let Some(v) = self.blx_type.get(&et).and_then(|m| m.get(opt)) {
                return Some(v);
            }
        }
        if self.scopes.has(opt, "GLOBAL") {
            return self.blx_global.get(opt);
        }
        None
    }

    /// A scalar biblatex option as a string ("" if unset).
    pub fn blx_str(&self, secnum: Option<&str>, opt: &str, entrytype: Option<&str>, citekey: Option<&str>) -> String {
        self.get_blx(secnum, opt, entrytype, citekey).and_then(|v| v.as_str()).unwrap_or("").to_string()
    }

    /// Perl truthiness of a biblatex option.
    pub fn blx_flag(&self, secnum: Option<&str>, opt: &str, entrytype: Option<&str>, citekey: Option<&str>) -> bool {
        self.get_blx(secnum, opt, entrytype, citekey).is_some_and(|v| v.truthy())
    }

    /// Integer value of a biblatex option (0 if unset or not a number).
    pub fn blx_int(&self, secnum: Option<&str>, opt: &str, entrytype: Option<&str>, citekey: Option<&str>) -> i64 {
        crate::utils::perl_num(&self.blx_str(secnum, opt, entrytype, citekey)) as i64
    }

    /// The per-entry option names set for an entry in a section.
    pub fn blx_entry_options(&self, secnum: &str, key: &str) -> Vec<String> {
        self.blx_entry.get(key).and_then(|m| m.get(secnum)).map(|m| m.keys().cloned().collect()).unwrap_or_default()
    }

    /// Global biblatex option `sortingtemplatename`.
    pub fn sortingtemplatename(&self) -> String {
        self.blx_str(None, "sortingtemplatename", None, None)
    }

    /// Apply the options and templates of a control file
    /// (`parse_ctrlfile`, everything up to sections and lists). Returns the
    /// warnings and an error for a fatal problem.
    pub fn apply_bcf(&mut self, cf: &ControlFile, warn: &mut Vec<String>) -> Result<(), String> {
        self.set_blx(None, "controlversion", BlxVal::Str(cf.version.clone()), None);
        for so in &cf.optionscopes {
            self.scopes.optscope.entry(so.name.clone()).or_default().push(so.scope.clone());
            self.scopes.scopeopt.entry(so.scope.clone()).or_default().insert(so.name.clone(), so.clone());
            match self.scopes.opttype.get(&so.name) {
                Some(t) if lc(t) != lc(&so.datatype) => {
                    warn.push(format!("Warning: Datatype for biblatex option '{}' has conflicting values, probably at different scopes. This is not supported.", so.name));
                }
                _ => {
                    self.scopes.opttype.insert(so.name.clone(), lc(&so.datatype));
                }
            }
        }
        // the controlversion option is set before scopes are known in Perl,
        // and so is never stored unless already scoped; mirror that
        for os in &cf.options {
            if os.component == "biber" && os.otype == "global" {
                for o in &os.options {
                    if self.is_explicit(&o.key) {
                        continue;
                    }
                    if o.multivalued {
                        // only collate_options-like multivalued biber options exist; keep the first
                        if let Some(v) = o.values.first() {
                            self.set(&o.key, v.content.clone());
                        }
                    } else if let Some(v) = o.values.first() {
                        self.set(&o.key, v.content.clone());
                    }
                }
            }
            if os.component == "biblatex" {
                let scope = if os.otype == "global" { None } else { Some(("ENTRYTYPE", os.otype.as_str())) };
                for o in &os.options {
                    let v = if o.multivalued { BlxVal::List(o.values.clone()) } else { BlxVal::Str(o.values.first().map(|v| v.content.clone()).unwrap_or_default()) };
                    self.set_blx(None, &o.key, v, scope);
                }
            }
        }
        if let Some(maps) = &cf.sourcemap {
            if let Some(user) = self.sourcemap.take() {
                let mut usms: Vec<SourceMaps> = user
                    .into_iter()
                    .map(|mut m| {
                        m.level = "user".into();
                        m
                    })
                    .collect();
                let docmaps: Vec<_> = maps.iter().filter(|m| m.level == "user").flat_map(|m| m.maps.iter().cloned()).collect();
                if !docmaps.is_empty() {
                    if let Some(cm) = usms.iter_mut().find(|m| m.level == "user") {
                        let mut nm = docmaps;
                        nm.extend(cm.maps.drain(..));
                        cm.maps = nm;
                    }
                }
                usms.extend(maps.iter().filter(|m| m.level == "driver" || m.level == "style").cloned());
                self.sourcemap = Some(usms);
            } else {
                self.sourcemap = Some(maps.clone());
            }
        }
        for (n, parts) in &cf.labelalphanametemplates {
            self.labelalphanametemplate.insert(n.clone(), parts.clone());
        }
        for t in &cf.labelalphatemplates {
            let v = BlxVal::LabelAlpha(Rc::new(t.clone()));
            if t.ltype == "global" {
                self.set_blx(None, "labelalphatemplate", v, None);
            } else {
                self.set_blx(None, "labelalphatemplate", v, Some(("ENTRYTYPE", t.ltype.as_str())));
            }
        }
        self.extradatespec = cf.extradatespec.clone();
        self.inheritance = cf.inheritance.clone().unwrap_or_default();
        if let Some(v) = &cf.noinit {
            self.noinit = v.clone();
        }
        if let Some(v) = &cf.nolabel {
            self.nolabel = v.clone();
        }
        if let Some(v) = &cf.nolabelwidthcount {
            self.nolabelwidthcount = v.clone();
        }
        if let Some(v) = &cf.nosort {
            self.nosort = v.clone();
        }
        if let Some(v) = &cf.nonamestring {
            self.nonamestring = v.clone();
        }
        let mut checkbase = false;
        for (n, parts) in &cf.uniquenametemplates {
            if parts.iter().any(|p| p.base.as_deref().is_some_and(|b| !b.is_empty() && b != "0")) {
                checkbase = true;
            }
            self.uniquenametemplate.insert(n.clone(), parts.clone());
        }
        if !checkbase {
            return Err("The uniquenametemplate must contain at least one 'base' part otherwise name disambiguation is impossible".into());
        }
        for (n, parts) in &cf.namehashtemplates {
            self.namehashtemplate.insert(n.clone(), parts.clone());
        }
        for (n, t) in &cf.sortingnamekeytemplates {
            self.sortingnamekeytemplate.insert(n.clone(), t.clone());
        }
        for (et, tl) in &cf.transliterations {
            let v = BlxVal::Translit(Rc::new(tl.clone()));
            if et == "*" {
                self.set_blx(None, "translit", v, None);
            } else {
                self.set_blx(None, "translit", v, Some(("ENTRYTYPE", et.as_str())));
            }
        }
        for (t, ex) in &cf.sortexclusions {
            self.set_blx(None, "sortexclusion", BlxVal::Set(Rc::new(ex.iter().cloned().collect())), Some(("ENTRYTYPE", t.as_str())));
        }
        for (t, inc) in &cf.sortinclusions {
            self.set_blx(None, "sortinclusion", BlxVal::Set(Rc::new(inc.iter().cloned().collect())), Some(("ENTRYTYPE", t.as_str())));
        }
        for (t, p) in &cf.presorts {
            match t {
                None => self.set_blx(None, "presort", BlxVal::Str(p.clone()), None),
                Some(t) => self.set_blx(None, "presort", BlxVal::Str(p.clone()), Some(("ENTRYTYPE", t.as_str()))),
            }
        }
        let sortlocale = self.blx_str(None, "sortlocale", None, None);
        for (n, loc, spec) in &cf.sortingtemplates {
            let l = loc.clone().filter(|l| !l.is_empty()).unwrap_or_else(|| sortlocale.clone());
            self.sortingtemplate.insert(n.clone(), SortingTemplate { locale: crate::utils::locale2bcp47(&l), spec: spec.clone() });
        }
        Ok(())
    }

    /// Compile the regex options (`preprocess_options`).
    pub fn preprocess_options(&mut self) -> Result<(), String> {
        // noinit, nolabel, nosort and nonamestring patterns are interpolated
        // as strings into `s/$re//gxms`, so they take /xms; nolabelwidthcount
        // goes through `qr//` first, so it takes no flags.
        let xms = |v: &Vec<String>| -> Result<Vec<Rc<PerlRegex>>, String> { v.iter().map(|r| PerlRegex::xms(r, false).map(Rc::new)).collect() };
        let named = |v: &Vec<(String, String)>| -> Result<Vec<NamedRegex>, String> {
            v.iter().map(|(n, r)| PerlRegex::xms(r, false).map(|re| NamedRegex { name: n.clone(), re: Rc::new(re) })).collect()
        };
        self.noinit_re = xms(&self.noinit)?;
        self.nolabel_re = xms(&self.nolabel)?;
        self.nolabelwidthcount_re = self.nolabelwidthcount.iter().map(|r| PerlRegex::new(r).map(Rc::new)).collect::<Result<_, _>>()?;
        self.nosort_re = named(&self.nosort)?;
        self.nonamestring_re = named(&self.nonamestring)?;
        Ok(())
    }

    /// `_init`: reset per-section state (key orders are kept).
    pub fn init_section_state(&mut self) {
        self.state.uniqignore.clear();
        self.state.crossrefkeys.clear();
        self.state.xrefkeys.clear();
        self.state.inheritance.clear();
    }

    pub fn set_keyorder(&mut self, sec: &str, key: &str, order: i64) {
        self.state.keyorder.entry(sec.to_string()).or_default().insert(key.to_string(), order);
    }

    pub fn get_keyorder(&self, sec: &str, key: &str) -> Option<i64> {
        self.state.keyorder.get(sec).and_then(|m| m.get(key)).copied()
    }

    pub fn set_internal_keyorder(&mut self, sec: &str, key: &str, order: i64) {
        self.state.internalkeyorder.entry(sec.to_string()).or_default().insert(key.to_string(), order);
    }

    pub fn get_internal_keyorder(&self, sec: &str, key: &str) -> Option<i64> {
        self.state.internalkeyorder.get(sec).and_then(|m| m.get(key)).copied()
    }

    pub fn get_keyorder_max(&self, sec: &str) -> i64 {
        self.state.keyorder.get(sec).and_then(|m| m.values().max().copied()).unwrap_or(0)
    }

    pub fn set_inheritance(&mut self, t: &str, source: &str, target: &str) {
        self.state.inheritance.entry(t.to_string()).or_default().entry(source.to_string()).or_default().insert(target.to_string());
    }

    pub fn get_inheritance(&self, t: &str, source: &str, target: &str) -> bool {
        self.state.inheritance.get(t).and_then(|m| m.get(source)).is_some_and(|s| s.contains(target))
    }

    /// Is there an inheritance path from `e1` to `e2`?
    pub fn is_inheritance_path(&self, t: &str, e1: &str, e2: &str) -> bool {
        let Some(edges) = self.state.inheritance.get(t) else { return false };
        let mut seen: HashSet<String> = HashSet::default();
        seen.insert(e1.to_string());
        let mut todo = std::collections::VecDeque::from([e1.to_string()]);
        while let Some(s) = todo.pop_front() {
            if let Some(ts) = edges.get(&s) {
                for t in ts {
                    if t == e2 {
                        return true;
                    }
                    if seen.insert(t.clone()) {
                        todo.push_back(t.clone());
                    }
                }
            }
        }
        false
    }

    pub fn add_uniq_ignore(&mut self, key: &str, field: &str, uniqs: Option<&str>) {
        let Some(u) = uniqs else { return };
        for x in crate::utils::split_comma(u) {
            self.state.uniqignore.entry(key.to_string()).or_default().entry(x).or_default().push(field.to_string());
        }
    }
}
