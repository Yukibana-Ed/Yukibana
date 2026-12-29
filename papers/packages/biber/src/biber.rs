//! The Biber object: the run state, logging, control file setup
//! (`parse_ctrlfile` sections and lists, `process_setup`) and the per-section
//! pipeline of `prepare`.

use std::collections::BTreeMap;
use crate::fxhash::HashMap;

use crate::bcf::{self, ControlFile, DataSourceDef};
use crate::btparse::{BtEntry, Macros};
use crate::config::{BlxVal, Config};
use crate::datamodel::DataModel;
use crate::entry::{Entry, Id, Value};
use crate::input::{Annotations, FileCache, ParsedBib};
use crate::section::{DataList, Section};
use crate::unicode::{lc, nfd};
use crate::version::BiberVersion;

/// A fatal error: biber has logged an ERROR and exits with status 2.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Fatal;

/// Where biber reads data sources from. Implementations decide what a
/// relative name means (the CLI reads the file system; the wasm build reads
/// a map of files given by the host).
pub trait FileSource {
    /// The bytes of the file `name`, or `None` when it does not exist.
    fn read(&self, name: &str) -> Option<Vec<u8>>;
}

impl FileSource for std::collections::HashMap<String, Vec<u8>> {
    fn read(&self, name: &str) -> Option<Vec<u8>> {
        self.get(name).cloned()
    }
}

/// What a run did to its main output file (the .bbl, see
/// [`crate::run::output_target`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum OutputFile {
    /// (Re)written with `RunOutput::bbl`, which is empty after a fatal error.
    #[default]
    Written,
    /// Left alone: biber stopped before it opened it (an unknown encoding
    /// on the command line, a bad config file), so an old .bbl stays.
    Kept,
    /// Deleted: the control file is malformed (the last LaTeX run stopped
    /// while biblatex wrote it), so no .bbl is left at all.
    Deleted,
}

/// The result of a run: the files biber would write and its exit status.
#[derive(Debug, Clone, Default)]
pub struct RunOutput {
    /// The .bbl bytes (empty after a fatal error, as biber leaves it).
    pub bbl: Vec<u8>,
    /// The .blg text.
    pub blg: String,
    /// 0 for success, 2 after errors.
    pub exit: i32,
    /// What happens to the .bbl file: written with `bbl`, kept as it was,
    /// or deleted.
    pub output: OutputFile,
}

/// Cache shared between runs (see `session.rs`): parsed .bib files keyed
/// by content and the options their parse depends on.
pub type ParseStore = HashMap<u64, ParsedBib>;

/// The Biber object for one run.
pub struct Biber<'a> {
    pub cfg: Config,
    pub dm: DataModel,
    pub version: BiberVersion,
    /// The release pinned by the options (`--texlive-year`,
    /// `--biber-version`), if any: see [`BiberVersion::select`].
    pub pinned: Option<BiberVersion>,
    /// Datafield sets, resolved against the data model (`%DATAFIELD_SETS`).
    pub dfs: HashMap<String, Vec<String>>,
    pub sections: Vec<Section>,
    pub datalists: Vec<DataList>,
    pub cur: usize,
    pub files: &'a dyn FileSource,
    pub ctrl_dir: String,
    pub ctrl_file: String,
    /// The main output's file name (`get_output_target_file`), for messages.
    pub output_target: String,
    /// Set when the run deleted its output file (a malformed control file).
    pub output_deleted: bool,
    pub blg: String,
    pub warnings: Vec<String>,
    /// Transliteration from/to pairs already looked up (`%TRANSLITERATORS`).
    pub translit_seen: std::cell::RefCell<crate::fxhash::HashSet<String>>,
    /// Warnings raised where only `&self` is at hand (sorting), logged by
    /// `process_list` once the list's sort data is made.
    pub pending_warnings: std::cell::RefCell<Vec<String>>,
    pub errors: usize,
    pub preamble: Vec<String>,
    next_id: Id,
    pub annotations: Annotations,
    /// Text::BibTeX's global macro table.
    pub macros: Macros,
    /// The bibtex input module's per-file cache (`$cache`), global across sections.
    pub bibcache: HashMap<String, FileCache>,
    pub globalds: HashMap<String, BtEntry>,
    pub citekey_aliases_cache: BTreeMap<String, String>,
    pub mapuniqcount: u64,
    pub cur_datasource: String,
    /// Text::BibTeX errors collected while `extract_entries` runs (biber's
    /// `local $Text::BibTeX::Error::Handler`): `None` outside it, where
    /// they would go to STDERR, not the .blg.
    pub tberrors: Option<Vec<crate::btparse::BtError>>,
    pub parse_store: Option<&'a mut ParseStore>,
    /// Output: per section, the entry templates, aliases and missing keys.
    pub out_entries: HashMap<String, HashMap<String, String>>,
    pub out_aliases: HashMap<String, BTreeMap<String, String>>,
    pub out_missing: HashMap<String, BTreeMap<String, String>>,
    /// Tool mode: the @COMMENTs of the data files, in order.
    pub comments: Vec<String>,
    /// Tool mode: macro text -> macro name (`%RSTRINGS`).
    pub rstrings: HashMap<String, String>,
    /// biblatexml driver's `$orig_key_order`: keys read per file.
    pub bltxml_key_order: HashMap<String, Vec<String>>,
    /// What DOT output draws (`set_graph`), kept only for `--output-format=dot`.
    pub graph: crate::out_dot::Graph,
}

impl<'a> Biber<'a> {
    /// A Biber object with default options, reading data through `files`.
    pub fn new(files: &'a dyn FileSource) -> Self {
        Biber {
            cfg: Config::with_defaults(),
            dm: DataModel::default(),
            version: BiberVersion::V2_24,
            pinned: None,
            dfs: HashMap::default(),
            sections: Vec::new(),
            datalists: Vec::new(),
            cur: 0,
            files,
            ctrl_dir: String::new(),
            ctrl_file: String::new(),
            output_target: String::new(),
            output_deleted: false,
            blg: String::new(),
            warnings: Vec::new(),
            translit_seen: Default::default(),
            pending_warnings: Default::default(),
            errors: 0,
            preamble: Vec::new(),
            next_id: 1,
            annotations: Annotations::new(),
            macros: Macros::default(),
            bibcache: HashMap::default(),
            globalds: HashMap::default(),
            citekey_aliases_cache: BTreeMap::new(),
            mapuniqcount: 0,
            cur_datasource: String::new(),
            tberrors: None,
            parse_store: None,
            out_entries: HashMap::default(),
            out_aliases: HashMap::default(),
            out_missing: HashMap::default(),
            comments: Vec::new(),
            rstrings: HashMap::default(),
            bltxml_key_order: HashMap::default(),
            graph: Default::default(),
        }
    }

    /// A fresh identifier for a name or name list.
    pub fn new_id(&mut self) -> Id {
        self.next_id += 1;
        self.next_id
    }

    pub fn info(&mut self, msg: &str) {
        self.blg.push_str(&format!("[0] Biber.pm:1> INFO - {}\n", msg));
    }

    /// A message in the wording of the release being followed: before 2.19,
    /// messages about an entry say "Entry 'key'" (or "in entry 'key'")
    /// where later releases say "<entrytype> entry 'key'".
    fn version_message<'m>(&self, msg: &'m str) -> std::borrow::Cow<'m, str> {
        if self.version.behaviour().entrytype_in_messages {
            return std::borrow::Cow::Borrowed(msg);
        }
        static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        let re = RE.get_or_init(|| regex::Regex::new(r"^(?:(Datamodel: )[^\s']+|(Field '[^']*' in )?[a-z][a-z0-9_-]*) entry '").expect("regex"));
        re.replace(msg, |c: &regex::Captures| match (c.get(1), c.get(2)) {
            (Some(d), _) => format!("{}Entry '", d.as_str()),
            (None, Some(f)) => format!("{}entry '", f.as_str()),
            (None, None) => "Entry '".to_string(),
        })
    }

    /// `biber_warn`: record a warning (logged at the end), and on the
    /// entry when given.
    pub fn warn(&mut self, msg: &str, entry: Option<&mut Entry>) {
        let msg = &*self.version_message(msg);
        if let Some(e) = entry {
            e.warnings.push(msg.to_string());
        }
        self.warnings.push(msg.to_string());
    }

    /// `biber_warn` against an entry of the current section by key.
    pub fn warn_key(&mut self, msg: &str, key: &str) {
        let msg = &*self.version_message(msg);
        let c = self.cur;
        if let Some(e) = self.sections[c].bibentry_mut(key) {
            e.warnings.push(msg.to_string());
        }
        self.warnings.push(msg.to_string());
    }

    /// `biber_error`: log an ERROR; fatal unless `--nodieonerror`.
    pub fn error(&mut self, msg: &str) -> Result<(), Fatal> {
        self.error_nodie(msg);
        if self.cfg.flag("nodieonerror") { Ok(()) } else { Err(Fatal) }
    }

    /// `biber_error($msg, 1)`: log an ERROR and go on.
    pub fn error_nodie(&mut self, msg: &str) {
        let msg = &*self.version_message(msg);
        self.blg.push_str(&format!("[0] Biber.pm:1> ERROR - {}\n", msg));
        self.errors += 1;
    }

    /// `display_end`: log the warnings and the counts.
    pub fn display_end(&mut self) {
        let ws = std::mem::take(&mut self.warnings);
        for w in &ws {
            let w = if self.version.behaviour().warn_nfc { crate::unicode::nfc(w) } else { w.clone() };
            self.blg.push_str(&format!("[0] Biber.pm:1> WARN - {}\n", w));
        }
        if !ws.is_empty() {
            let n = ws.len();
            self.info(&format!("WARNINGS: {}", n));
        }
        if self.errors > 0 {
            let n = self.errors;
            self.info(&format!("ERRORS: {}", n));
        }
    }

    pub fn section(&self) -> &Section {
        &self.sections[self.cur]
    }

    pub fn section_mut(&mut self) -> &mut Section {
        &mut self.sections[self.cur]
    }

    pub fn cur_secnum(&self) -> String {
        self.sections[self.cur].number.clone()
    }

    /// A datafield set's members (`$DATAFIELD_SETS{lc $name}`).
    pub fn dfs_get(&self, name: &str) -> Option<Vec<String>> {
        self.dfs.get(&lc(name)).cloned()
    }

    /// `parse_ctrlfile`: read the .bcf, set options, the data model, the
    /// sections and the lists.
    pub fn parse_ctrlfile(&mut self, bcf_bytes: &[u8]) -> Result<(), Fatal> {
        let text = match std::str::from_utf8(bcf_bytes) {
            Ok(t) => t.to_string(),
            Err(_) => bcf_bytes.iter().map(|b| *b as char).collect(),
        };
        // `$checkbuf` is false for an empty file (or one that is just "0")
        if text.is_empty() || text == "0" {
            let p = self.ctrl_file.clone();
            self.error(&format!("{} is not UTF-8 or even latin1, please delete it and run latex again or check that biblatex is writing a valid .bcf file.", p))?;
        }
        // The well-formedness check reads the file as it is; the parse reads
        // it split on \R (which takes vertical tabs and form feeds away).
        let rejected = bcf::libxml_rejects(&text);
        let text = crate::input::split_lines_r(&text).into_iter().map(|l| if l.contains("<bcf:datasource") { l.to_string() } else { nfd(l) }).collect::<Vec<_>>().join("\n");
        let parsed = if rejected { Err(String::new()) } else { bcf::parse(&text) };
        let cf = match parsed {
            Ok(cf) => cf,
            Err(_) => {
                // biber unlinks the output it opened (not standard output) and stops
                let target = self.output_target.clone();
                self.output_deleted = target != "-";
                self.error(&format!("{} is malformed, last biblatex run probably failed. Deleted {}", self.ctrl_file, target))?;
                return Err(Fatal);
            }
        };
        self.version = BiberVersion::select(self.pinned, &cf.version, &cf.bltxversion);
        if cf.version != self.version.bcf_version() {
            let msg = format!(
                "Error: Found biblatex control file version {}, expected version {}.\nThis means that your biber ({}) and biblatex ({}) versions are incompatible.\nSee compat matrix in biblatex or biber PDF documentation.",
                cf.version,
                self.version.bcf_version(),
                self.version.as_str(),
                cf.bltxversion
            );
            self.error(&msg)?;
        }
        let mut warns = Vec::new();
        let r = self.cfg.apply_bcf(&cf, &mut warns);
        for w in warns {
            self.warn(&w, None);
        }
        if let Err(e) = r {
            self.error(&e)?;
        }
        self.setup_sections(&cf)?;
        // data model
        let ann = self.cfg.gets("annotation_marker").to_string();
        let nam = self.cfg.gets("named_annotation_marker").to_string();
        let def = cf.datamodel.clone().unwrap_or_default();
        let user = self.cfg.configfile_datamodels.first().cloned();
        match DataModel::new(&def, user.as_ref(), self.cfg.flag("no_default_datamodel"), &ann, &nam) {
            Ok(dm) => {
                self.dm = dm;
                if !self.version.behaviour().namehash_templates {
                    // Before 2.20 name hashes use every name part in full:
                    // the same as a "global" template of full parts
                    let parts = self.dm.get_constant_value("nameparts").into_iter().map(|np| crate::bcf::NhPart { namepart: np, hashscope: "full".into() }).collect();
                    self.cfg.namehashtemplate.insert("global".into(), parts);
                }
            }
            Err(e) => {
                self.error(&e)?;
            }
        }
        // datafield sets
        let dfss: Vec<(String, Vec<bcf::DfsMember>)> = self.cfg.configfile_dfs.iter().chain(cf.datafieldsets.iter()).cloned().collect();
        for (name, members) in &dfss {
            let mut fs = Vec::new();
            for m in members {
                match m {
                    bcf::DfsMember::Field(f) => fs.push(f.clone()),
                    bcf::DfsMember::Types { fieldtype: Some(ft), datatype: Some(dt) } => fs.extend(self.dm.get_fields_of_type(ft, &[dt.as_str()], None)),
                    bcf::DfsMember::Types { fieldtype: Some(ft), datatype: None } => fs.extend(self.dm.get_fields_of_fieldtype(ft)),
                    bcf::DfsMember::Types { fieldtype: None, datatype: Some(dt) } => fs.extend(self.dm.get_fields_of_datatype(&[dt.as_str()])),
                    _ => {}
                }
            }
            self.dfs.insert(lc(name), fs);
        }
        self.setup_bibtex_output();
        Ok(())
    }

    fn setup_sections(&mut self, cf: &ControlFile) -> Result<(), Fatal> {
        let mut bibdatasources: BTreeMap<String, Vec<DataSourceDef>> = BTreeMap::new();
        for ds in &cf.bibdata {
            let v = bibdatasources.entry(ds.section.clone()).or_default();
            if !v.iter().any(|d| d.dtype == ds.dtype && d.datatype == ds.datatype && d.name == ds.name) {
                let mut d = ds.clone();
                if d.encoding.is_none() {
                    d.encoding = Some(self.cfg.gets("input_encoding").to_string());
                }
                v.push(d);
            }
        }
        if bibdatasources.is_empty() {
            self.warn("No data sources defined!", None);
            return Err(Fatal);
        }
        let mut key_flag = false;
        for sd in &cf.sections {
            let secnum = sd.number.clone();
            let idx = match self.sections.iter().position(|s| s.number == secnum) {
                Some(i) => i,
                None => {
                    self.sections.push(Section::new(&secnum));
                    self.sections.len() - 1
                }
            };
            if self.sections[idx].datasources.is_none() {
                self.sections[idx].datasources = bibdatasources.get(&secnum).cloned();
            }
            // \cite takes precedence over \nocite
            let mut prekeys: Vec<bcf::CiteKey> = Vec::new();
            for kc in &sd.citekeys {
                let key = nfd(&kc.key);
                if kc.nocite {
                    if !prekeys.iter().any(|p| nfd(&p.key) == key) {
                        prekeys.push(kc.clone());
                    }
                } else if prekeys.iter().any(|p| nfd(&p.key) == key && p.nocite) {
                    for p in prekeys.iter_mut() {
                        if nfd(&p.key) == key {
                            p.nocite = false;
                        }
                    }
                } else {
                    prekeys.push(kc.clone());
                }
            }
            let mut keys: Vec<String> = Vec::new();
            for kc in &prekeys {
                let key = nfd(&kc.key);
                let order = kc.order.as_deref().map(|o| crate::utils::perl_num(o) as i64).unwrap_or(0);
                let sec = &mut self.sections[idx];
                if key == "*" {
                    sec.allkeys = true;
                    if self.version.behaviour().allkeys_order {
                        self.cfg.set_keyorder(&secnum, &key, order);
                    }
                    if kc.nocite {
                        sec.allkeys_nocite = true;
                    }
                    key_flag = true;
                    *sec.seenkeys.entry(key.clone()).or_insert(0) += 1;
                } else if sec.seenkeys.get(&key).copied().unwrap_or(0) == 0 {
                    if self.version.behaviour().seen_counts_all_keys {
                        *sec.seenkeys.entry(key.clone()).or_insert(0) += 1;
                    }
                    if kc.ctype.as_deref() == Some("set") {
                        let members = crate::utils::split_comma(kc.members.as_deref().unwrap_or(""));
                        sec.set_dynamic_set(&key, members);
                        keys.push(key.clone());
                        key_flag = true;
                    } else {
                        if kc.nocite {
                            sec.add_nocite(&key);
                        } else {
                            sec.add_cite(&key);
                        }
                        self.cfg.set_keyorder(&secnum, &key, order);
                        if let Some(io) = kc.intorder.as_deref().filter(|s| !s.is_empty() && *s != "0") {
                            self.cfg.set_internal_keyorder(&secnum, &key, crate::utils::perl_num(io) as i64);
                        }
                        keys.push(key.clone());
                        key_flag = true;
                        if !self.version.behaviour().seen_counts_all_keys {
                            *self.sections[idx].seenkeys.entry(key.clone()).or_insert(0) += 1;
                        }
                    }
                } else if self.version.behaviour().seen_counts_all_keys {
                    *sec.seenkeys.entry(key.clone()).or_insert(0) += 1;
                }
            }
            for (k, c) in &sd.citekeycounts {
                self.sections[idx].citecount.insert(nfd(k), c.clone());
            }
            if self.sections[idx].allkeys {
                self.sections[idx].del_citekeys();
                self.info(&format!("Using all citekeys in bib section {}", secnum));
            } else {
                self.info(&format!("Found {} citekeys in bib section {}", keys.len(), secnum));
                self.sections[idx].add_citekeys(&keys);
            }
        }
        // data lists
        let globalss = self.cfg.sortingtemplatename();
        for l in &cf.datalists {
            let ltype = l.ltype.clone().unwrap_or_default();
            let name = l.name.clone().unwrap_or_default();
            let dup = self.datalists.iter().any(|d| {
                d.section == l.section
                    && d.name == name
                    && d.ltype == ltype
                    && d.sortingtemplatename == l.sortingtemplatename
                    && d.sortingnamekeytemplatename == l.sortingnamekeytemplatename
                    && d.labelprefix == l.labelprefix
                    && d.uniquenametemplatename == l.uniquenametemplatename
                    && d.labelalphanametemplatename == l.labelalphanametemplatename
                    && d.namehashtemplatename == l.namehashtemplatename
            });
            if dup && !self.version.behaviour().duplicate_datalists {
                continue;
            }
            if self.version.behaviour().warn_undefined_sorting_template && !self.cfg.sortingtemplate.contains_key(&l.sortingtemplatename) {
                self.warn(&format!("Datalist '{}' uses the sorting template '{}', which is not defined - using the global sorting template instead", name, l.sortingtemplatename), None);
            }
            let dname = if name.is_empty() && !self.version.behaviour().namehash_templates {
                format!("{}/{}/{}/{}/{}", l.sortingtemplatename, l.sortingnamekeytemplatename, l.labelprefix, l.uniquenametemplatename, l.labelalphanametemplatename)
            } else if name.is_empty() {
                format!("{}/{}/{}/{}/{}/{}", l.sortingtemplatename, l.sortingnamekeytemplatename, l.labelprefix, l.uniquenametemplatename, l.labelalphanametemplatename, l.namehashtemplatename)
            } else {
                name.clone()
            };
            let mut dl = DataList {
                section: l.section.clone(),
                name: dname,
                ltype: if ltype.is_empty() { "entry".into() } else { ltype },
                sortingtemplatename: l.sortingtemplatename.clone(),
                sortingnamekeytemplatename: l.sortingnamekeytemplatename.clone(),
                uniquenametemplatename: l.uniquenametemplatename.clone(),
                labelalphanametemplatename: l.labelalphanametemplatename.clone(),
                namehashtemplatename: if l.namehashtemplatename.is_empty() { "global".into() } else { l.namehashtemplatename.clone() },
                labelprefix: l.labelprefix.clone(),
                filters: l.filters.clone(),
                ..Default::default()
            };
            dl.sortinit_locale = self.sortinit_locale(&dl.sortingtemplatename);
            self.datalists.push(dl);
        }
        for sd in &cf.sections {
            let secnum = &sd.number;
            let gname = self.global_list_name(&globalss);
            let exists = self.datalists.iter().any(|d| {
                d.section == *secnum
                    && d.ltype == "entry"
                    && d.sortingtemplatename == globalss
                    && d.sortingnamekeytemplatename == "global"
                    && d.uniquenametemplatename == "global"
                    && d.labelalphanametemplatename == "global"
                    && d.namehashtemplatename == "global"
                    && d.labelprefix.is_empty()
                    && d.name == gname
            });
            if !exists {
                self.push_global_list(secnum);
            }
        }
        if !key_flag {
            let p = self.ctrl_file.clone();
            self.warn(&format!("The file '{}' does not contain any citations!", p), None);
        }
        self.normalise_utf8()
    }

    /// `normalise_utf8`: spell UTF-8 encodings as `UTF-8`; an unknown input
    /// or output encoding is an error (fatal unless `--nodieonerror`).
    pub fn normalise_utf8(&mut self) -> Result<(), Fatal> {
        for opt in ["input_encoding", "output_encoding"] {
            let enc = self.cfg.gets(opt).to_string();
            if enc.to_ascii_lowercase() == "utf8" || enc.to_ascii_lowercase() == "utf-8" {
                self.cfg.set(opt, "UTF-8");
            } else if crate::encoding::find(&enc).is_none() {
                self.error(&format!("Unknown encoding '{}' for option '{}'", enc, opt))?;
            }
        }
        Ok(())
    }

    /// The name of a section's default list: `<sorting>/global//global/global/global`
    /// (without the namehash template part before 2.20).
    fn global_list_name(&self, globalss: &str) -> String {
        if self.version.behaviour().namehash_templates {
            format!("{}/global//global/global/global", globalss)
        } else {
            format!("{}/global//global/global", globalss)
        }
    }

    fn push_global_list(&mut self, secnum: &str) {
        let globalss = self.cfg.sortingtemplatename();
        let mut dl = DataList {
            section: secnum.to_string(),
            name: self.global_list_name(&globalss),
            ltype: "entry".into(),
            sortingtemplatename: globalss.clone(),
            sortingnamekeytemplatename: "global".into(),
            uniquenametemplatename: "global".into(),
            labelalphanametemplatename: "global".into(),
            namehashtemplatename: "global".into(),
            ..Default::default()
        };
        dl.sortinit_locale = self.sortinit_locale(&globalss);
        self.datalists.push(dl);
    }

    fn sortinit_locale(&self, stn: &str) -> String {
        let sl = self.cfg.gets("sortlocale");
        if self.version.behaviour().sortinit_uses_sortlocale && !sl.is_empty() && sl != "0" {
            return sl.to_string();
        }
        self.cfg.sortingtemplate.get(stn).map(|t| t.locale.clone()).unwrap_or_default()
    }

    /// `process_setup`.
    pub fn process_setup(&mut self) {
        if self.cfg.gets("output_format") == "bibtex" {
            self.sections.retain(|s| s.number == crate::tool::TOOL_SECTION);
        }
        let nums: Vec<String> = self.sections.iter().map(|s| s.number.clone()).collect();
        for n in nums {
            if !self.datalists.iter().any(|d| d.section == n && d.ltype == "entry") {
                self.push_global_list(&n);
            }
        }
        let oe = self.cfg.gets("output_encoding").to_ascii_lowercase();
        let ie = self.cfg.gets("input_encoding").to_ascii_lowercase();
        if oe.contains("ascii") && !ie.contains("ascii") {
            self.cfg.set("output_safechars", "1");
        }
    }

    /// `prepare`: the whole pipeline for every section with keys.
    pub fn prepare(&mut self) -> Result<(), Fatal> {
        self.process_setup();
        for i in 0..self.sections.len() {
            if self.sections[i].get_citekeys().is_empty() && !self.sections[i].allkeys {
                continue;
            }
            self.cur = i;
            let secnum = self.cur_secnum();
            self.info(&format!("Processing section {}", secnum));
            self.sections[i].reset_caches();
            self.cfg.init_section_state();
            if let Err(e) = self.cfg.preprocess_options() {
                self.error(&e)?;
            }
            // BIBER_RS_TIMING=1 prints per-phase times (native only: no env or clock in wasm).
            let mut t0 = std::env::var_os("BIBER_RS_TIMING").map(|_| std::time::Instant::now());
            self.fetch_data()?;
            if let Some(t) = t0 { eprintln!("{:>8.1} ms fetch_data", t.elapsed().as_secs_f64() * 1000.0); t0 = Some(std::time::Instant::now()); }
            self.process_citekey_aliases();
            if let Some(t) = t0 { eprintln!("{:>8.1} ms process_citekey_aliases", t.elapsed().as_secs_f64() * 1000.0); t0 = Some(std::time::Instant::now()); }
            self.instantiate_dynamic();
            if let Some(t) = t0 { eprintln!("{:>8.1} ms instantiate_dynamic", t.elapsed().as_secs_f64() * 1000.0); t0 = Some(std::time::Instant::now()); }
            self.resolve_alias_refs();
            if let Some(t) = t0 { eprintln!("{:>8.1} ms resolve_alias_refs", t.elapsed().as_secs_f64() * 1000.0); t0 = Some(std::time::Instant::now()); }
            self.resolve_xdata()?;
            if let Some(t) = t0 { eprintln!("{:>8.1} ms resolve_xdata", t.elapsed().as_secs_f64() * 1000.0); t0 = Some(std::time::Instant::now()); }
            self.cite_setmembers();
            if let Some(t) = t0 { eprintln!("{:>8.1} ms cite_setmembers", t.elapsed().as_secs_f64() * 1000.0); t0 = Some(std::time::Instant::now()); }
            self.preprocess_sets();
            if let Some(t) = t0 { eprintln!("{:>8.1} ms preprocess_sets", t.elapsed().as_secs_f64() * 1000.0); t0 = Some(std::time::Instant::now()); }
            self.calculate_interentry();
            if let Some(t) = t0 { eprintln!("{:>8.1} ms calculate_interentry", t.elapsed().as_secs_f64() * 1000.0); t0 = Some(std::time::Instant::now()); }
            self.process_interentry()?;
            if let Some(t) = t0 { eprintln!("{:>8.1} ms process_interentry", t.elapsed().as_secs_f64() * 1000.0); t0 = Some(std::time::Instant::now()); }
            self.validate_datamodel()?;
            if let Some(t) = t0 { eprintln!("{:>8.1} ms validate_datamodel", t.elapsed().as_secs_f64() * 1000.0); t0 = Some(std::time::Instant::now()); }
            self.postprocess_sets();
            if let Some(t) = t0 { eprintln!("{:>8.1} ms postprocess_sets", t.elapsed().as_secs_f64() * 1000.0); t0 = Some(std::time::Instant::now()); }
            self.process_entries_static();
            if let Some(t) = t0 { eprintln!("{:>8.1} ms process_entries_static", t.elapsed().as_secs_f64() * 1000.0); t0 = Some(std::time::Instant::now()); }
            self.process_lists()?;
            if let Some(t) = t0 { eprintln!("{:>8.1} ms process_lists", t.elapsed().as_secs_f64() * 1000.0); t0 = Some(std::time::Instant::now()); }
            self.create_output_section();
            if let Some(t) = t0 { eprintln!("{:>8.1} ms create_output_section", t.elapsed().as_secs_f64() * 1000.0); t0 = Some(std::time::Instant::now()); }
        }
        Ok(())
    }

    /// Resolve a data source name like `locate_data_file`: as given, then
    /// relative to the control file's directory.
    pub fn locate(&self, name: &str) -> Option<(String, Vec<u8>)> {
        if let Some(b) = self.files.read(name) {
            return Some((name.to_string(), b));
        }
        if !self.ctrl_dir.is_empty() && !name.starts_with('/') {
            let p = format!("{}/{}", self.ctrl_dir.trim_end_matches('/'), name);
            if let Some(b) = self.files.read(&p) {
                return Some((p, b));
            }
        }
        None
    }

    /// `fetch_data`.
    pub(crate) fn fetch_data(&mut self) -> Result<(), Fatal> {
        let secnum = self.cur_secnum();
        let citekeys = self.section().get_static_citekeys();
        if self.cfg.flag("clrmacros") {
            self.macros = Macros::default();
        }
        if !self.cfg.flag("nostdmacros") {
            crate::input::add_months(&mut self.macros);
        }
        let mut remaining = citekeys;
        let dss = self.section().datasources.clone().unwrap_or_default();
        for ds in &dss {
            if !matches!(ds.datatype.as_str(), "bibtex" | "biblatexml") || ds.dtype != "file" {
                self.error(&format!("biber-rs: data source type '{}' / '{}' is not supported yet", ds.dtype, ds.datatype))?;
                continue;
            }
            if self.cfg.flag("tool") {
                self.info(&format!("Looking for {} {} '{}'", ds.datatype, ds.dtype, ds.name));
            } else {
                self.info(&format!("Looking for {} {} '{}' for section {}", ds.datatype, ds.dtype, ds.name, secnum));
            }
            let enc = ds.encoding.clone().unwrap_or_else(|| self.cfg.gets("input_encoding").to_string());
            remaining = self.extract_entries_ds(&ds.name, &ds.datatype, &enc, remaining)?;
        }
        for k in remaining {
            self.warn(&format!("I didn't find a database entry for '{}' (section {})", k, secnum), None);
            self.section_mut().del_citekey(&k);
            self.section_mut().add_undef_citekey(&k);
        }
        let keys: Vec<String> = self.section().get_citekeys().to_vec();
        let mut kwd = Vec::new();
        let mut missing = Vec::new();
        self.get_dependents(keys, &mut kwd, &mut missing)?;
        Ok(())
    }

    fn extract_entries_ds(&mut self, name: &str, datatype: &str, enc: &str, keys: Vec<String>) -> Result<Vec<String>, Fatal> {
        match self.locate(name) {
            Some((path, _)) => {
                self.cur_datasource = path.clone();
                if datatype == "biblatexml" {
                    return self.extract_entries_bltxml(&path, keys);
                }
                self.extract_entries(&path, enc, keys)
            }
            None => {
                self.error(&format!("Cannot find '{}'!", name))?;
                Ok(keys)
            }
        }
    }

    /// `get_dependents`: fetch crossref/xref/xdata/set/related targets.
    fn get_dependents(&mut self, keys: Vec<String>, keyswithdeps: &mut Vec<String>, missing: &mut Vec<String>) -> Result<(), Fatal> {
        let mut new_deps: Vec<String> = Vec::new();
        let push_u = |v: &mut Vec<String>, k: &str| {
            if !v.iter().any(|x| x == k) {
                v.push(k.to_string());
            }
        };
        for citekey in &keys {
            let sec = self.section();
            if let Some(real) = sec.citekey_alias.get(citekey).cloned() {
                new_deps.push(real.clone());
                push_u(keyswithdeps, &real);
            } else if sec.is_dynamic_set(citekey) {
                for dm in sec.get_dynamic_set(citekey) {
                    if self.section().bibentry(&dm).is_none() {
                        new_deps.push(dm);
                        push_u(keyswithdeps, citekey);
                    }
                }
            } else if let Some(be) = sec.bibentry(citekey) {
                for xd in &be.xdatarefs {
                    for xr in &xd.xdataentries {
                        if sec.bibentry(xr).is_none() {
                            new_deps.push(xr.clone());
                        }
                        push_u(keyswithdeps, citekey);
                    }
                }
                for f in ["xref", "crossref"] {
                    if let Some(rk) = be.get(f).and_then(Value::as_str).filter(|s| !s.is_empty() && *s != "0") {
                        if sec.bibentry(rk).is_none() {
                            new_deps.push(rk.to_string());
                        }
                        push_u(keyswithdeps, citekey);
                    }
                }
                if be.entrytype() == "set" {
                    if let Some(sm) = be.get_list("entryset") {
                        for m in sm {
                            if !sec.has_citekey(m) {
                                new_deps.push(m.clone());
                                push_u(keyswithdeps, citekey);
                            }
                        }
                    }
                }
                if let Some(rel) = be.get_list("related").cloned() {
                    for rm in rel {
                        if !self.section().has_citekey(&rm) && !self.section().relkeys.contains(&rm) {
                            self.section_mut().relkeys.insert(rm.clone());
                            new_deps.push(rm);
                        }
                        push_u(keyswithdeps, citekey);
                    }
                }
            }
        }
        let mut seen = crate::fxhash::HashSet::default();
        new_deps.retain(|k| seen.insert(k.clone()));
        if !new_deps.is_empty() {
            if self.section().allkeys {
                for dk in &new_deps {
                    if !self.section().has_citekey(dk) {
                        missing.push(dk.clone());
                    }
                }
            } else {
                *missing = new_deps.clone();
                let dss = self.section().datasources.clone().unwrap_or_default();
                for ds in &dss {
                    if missing.is_empty() {
                        break;
                    }
                    let enc = ds.encoding.clone().unwrap_or_default();
                    let m = std::mem::take(missing);
                    *missing = self.extract_entries_ds(&ds.name, &ds.datatype, &enc, m)?;
                }
                for dk in &new_deps {
                    if self.section().bibentry(dk).is_none() && !self.section().citekey_alias.contains_key(dk) && !missing.contains(dk) {
                        missing.push(dk.clone());
                    }
                }
            }
            for mk in missing.iter() {
                new_deps.retain(|k| k != mk);
            }
        }
        if !new_deps.is_empty() {
            let mut m2 = Vec::new();
            self.get_dependents(new_deps, keyswithdeps, &mut m2)?;
        }
        for kwd in keyswithdeps.clone() {
            for mk in missing.clone() {
                self.remove_undef_dependent(&kwd, &mk);
            }
        }
        Ok(())
    }

    /// `remove_undef_dependent`: drop a missing key from where an entry
    /// refers to it.
    fn remove_undef_dependent(&mut self, citekey: &str, missing_key: &str) {
        let secnum = self.cur_secnum();
        let noremove = self.cfg.flag("tool_noremove_missing_dependants");
        let dmems = self.section().get_dynamic_set(citekey);
        if !dmems.is_empty() {
            if dmems.iter().any(|k| k == missing_key) {
                let ms: Vec<String> = dmems.into_iter().filter(|k| k != missing_key).collect();
                self.section_mut().set_dynamic_set(citekey, ms);
                self.warn(&format!("I didn't find a database entry for dynamic set member '{}' - ignoring (section {})", missing_key, secnum), None);
            }
            return;
        }
        let mut warn: Vec<String> = Vec::new();
        let related_clears = self.version.behaviour().related_removal_clears;
        let Some(be) = self.section_mut().bibentry_mut(citekey) else { return };
        for f in ["xref", "crossref"] {
            if be.truthy(f) && be.get_str(f) == missing_key {
                warn.push(format!("I didn't find a database entry for {} '{}' in entry '{}' - ignoring (section {})", f, missing_key, citekey, secnum));
                if !noremove {
                    be.del_field(f);
                }
            }
        }
        if let Some(xd) = be.get_list("xdata").cloned() {
            if xd.iter().any(|k| k == missing_key) {
                warn.push(format!("I didn't find a database entry for xdata entry '{}' in entry '{}' - ignoring (section {})", missing_key, citekey, secnum));
            }
            if !noremove {
                be.set_datafield("xdata", Value::List(xd.into_iter().filter(|k| k != missing_key).collect()));
            }
        }
        if be.entrytype() == "set" {
            if let Some(es) = be.get_list("entryset").cloned() {
                if es.iter().any(|k| k == missing_key) {
                    be.set_datafield("entryset", Value::List(es.into_iter().filter(|k| k != missing_key).collect()));
                    warn.push(format!("I didn't find a database entry for static set member '{}' in entry '{}' - ignoring (section {})", missing_key, citekey, secnum));
                }
            }
        }
        if let Some(rel) = be.get_list("related").cloned() {
            if rel.iter().any(|k| k == missing_key) {
                let r: Vec<String> = rel.into_iter().filter(|k| k != missing_key).collect();
                if r.is_empty() && related_clears {
                    be.del_field("relatedtype");
                    be.del_field("relatedstring");
                }
                be.set_datafield("related", Value::List(r));
                warn.push(format!("I didn't find a database entry for related entry '{}' in entry '{}' - ignoring (section {})", missing_key, citekey, secnum));
            }
        }
        for w in warn {
            self.warn(&w, None);
        }
    }

    fn process_citekey_aliases(&mut self) {
        let keys: Vec<String> = self.section().get_citekeys().to_vec();
        for k in keys {
            if self.section().citekey_alias.contains_key(&k) {
                self.section_mut().del_citekey(&k);
            }
        }
    }

    /// `instantiate_dynamic`: dynamic set entries, then related entry clones.
    fn instantiate_dynamic(&mut self) {
        let secnum = self.cur_secnum();
        for dset in self.section().dynamic_set_keys() {
            let members: Vec<String> = self.section().get_dynamic_set(&dset).into_iter().map(|m| self.section().citekey_alias.get(&m).cloned().unwrap_or(m)).collect();
            self.section_mut().set_dynamic_set(&dset, members.clone());
            let mut be = Entry::default();
            be.set_field("entrytype", Value::Str("set".into()));
            be.set_field("entryset", Value::List(members.clone()));
            be.set_field("citekey", Value::Str(dset.clone()));
            be.set_field("datatype", Value::Str("dynamic".into()));
            self.section_mut().bibentries.insert(dset.clone(), be);
            let minorder = members.iter().filter_map(|m| self.cfg.get_keyorder(&secnum, m)).min();
            if let Some(mo) = minorder.filter(|m| *m != 0 && self.version.behaviour().dynamic_set_member_order) {
                self.cfg.set_keyorder(&secnum, &dset, mo);
            }
            for m in &members {
                if self.cfg.gets("output_format") == "dot" {
                    self.graph.set(&dset, m);
                }
                self.relclone(m);
            }
        }
        let keys: Vec<String> = self.section().get_citekeys().to_vec();
        for k in keys {
            self.relclone(&k);
        }
    }

    pub(crate) fn resolve_alias_refs(&mut self) {
        if self.cfg.flag("tool") && !(self.cfg.flag("output_resolve_crossrefs") || self.cfg.flag("output_resolve_xdata")) {
            return;
        }
        let keys: Vec<String> = self.section().get_citekeys().to_vec();
        for k in keys {
            let aliases = self.section().citekey_alias.clone();
            let Some(be) = self.section_mut().bibentry_mut(&k) else { continue };
            for f in ["xref", "crossref"] {
                let rk = be.get_str(f).to_string();
                if !rk.is_empty() {
                    if let Some(r) = aliases.get(&rk) {
                        be.set_datafield(f, Value::Str(r.clone()));
                    }
                }
            }
            for xd in be.xdatarefs.iter_mut() {
                xd.xdataentries = xd.xdataentries.iter().map(|r| aliases.get(r).cloned().unwrap_or_else(|| r.clone())).collect();
            }
        }
    }

    fn cite_setmembers(&mut self) {
        let keys: Vec<String> = self.section().get_citekeys().to_vec();
        for k in keys {
            let Some(be) = self.section().bibentry(&k) else { continue };
            if be.entrytype() != "set" {
                continue;
            }
            let Some(es) = be.get_list("entryset").cloned() else { continue };
            if es.is_empty() {
                continue;
            }
            let real: Vec<String> = es.iter().map(|m| self.section().citekey_alias.get(m).cloned().unwrap_or_else(|| m.clone())).collect();
            if let Some(be) = self.section_mut().bibentry_mut(&k) {
                be.set_datafield("entryset", Value::List(real.clone()));
            }
            for m in &real {
                self.section_mut().add_citekeys(std::slice::from_ref(m));
                if self.cfg.gets("output_format") == "dot" {
                    self.graph.set(&k, m);
                }
            }
            self.set_inherit_from(&k, &real[0]);
            if self.section().bibentry(&k).is_some_and(|b| b.truthy("crossref")) {
                let msg = format!("Field 'crossref' is no longer needed in set entries in Biber - ignoring in entry '{}'", k);
                self.warn_key(&msg, &k);
                if let Some(be) = self.section_mut().bibentry_mut(&k) {
                    be.del_field("crossref");
                }
            }
        }
    }

    pub(crate) fn preprocess_sets(&mut self) {
        if self.cfg.flag("tool") && !self.cfg.flag("output_resolve_sets") {
            return;
        }
        let keys: Vec<String> = self.section().get_citekeys().to_vec();
        for k in keys {
            let Some(be) = self.section().bibentry(&k) else { continue };
            if be.entrytype() != "set" {
                continue;
            }
            let Some(es) = be.get_list("entryset").cloned() else {
                self.warn_key(&format!("Set entry '{}' has no entryset field, ignoring", k), &k);
                continue;
            };
            for m in es {
                self.section_mut().set_set_pc(&k, &m);
                self.section_mut().set_set_cp(&m, &k);
                self.relclone(&m);
            }
        }
    }

    fn postprocess_sets(&mut self) {
        let secnum = self.cur_secnum();
        let keys: Vec<String> = self.section().get_citekeys().to_vec();
        let opts: Vec<String> = ["skipbib", "skiplab", "skipbiblist", "uniquename=false", "uniquelist=false"].iter().map(|s| s.to_string()).collect();
        for k in keys {
            let children = self.section().get_set_children(&k);
            // `if (my @entrysetkeys = get_set_children)`: entries with
            // members (biber's "No entryset found" warning inside is dead code)
            if !children.is_empty() {
                for m in &children {
                    self.process_entry_options(m, &opts, &secnum);
                    if self.section().bibentry(m).is_some_and(|b| b.get_datafield("entryset").is_some()) {
                        let msg = format!("Field 'entryset' is no longer needed in set member entries in Biber - ignoring in entry '{}'", m);
                        self.warn_key(&msg, m);
                        if let Some(me) = self.section_mut().bibentry_mut(m) {
                            me.del_field("entryset");
                        }
                    }
                    if let Some(me) = self.section_mut().bibentry_mut(m) {
                        me.set_field("entryset", Value::List(vec![k.clone()]));
                    }
                }
            } else if !self.section().get_set_parents(&k).is_empty() {
                self.process_entry_options(&k, &opts, &secnum);
            }
        }
    }

    /// `set_inherit_from`: a set parent takes the fields of its first
    /// member that it does not have (not annotations or shorthand).
    fn set_inherit_from(&mut self, key: &str, parent: &str) {
        let Some(p) = self.section().bibentry(parent).cloned() else { return };
        let Some(be) = self.section().bibentry(key) else { return };
        let sh = self.version.behaviour().set_shorthand;
        let todo: Vec<String> = p.datafield_names().into_iter().filter(|f| !be.exists(f) && f != "annotation" && !(sh && f == "shorthand")).collect();
        for f in todo {
            let Some(v) = p.get_datafield(&f) else { continue };
            let v = self.inherited_value(v);
            if let Some(be) = self.section_mut().bibentry_mut(key) {
                be.set_datafield(&f, v);
            }
        }
        for datefield in self.dm.helpers.datefields.clone() {
            let df = datefield.strip_suffix("date").unwrap_or(&datefield);
            let k = format!("{df}datesplit");
            if let Some(v) = p.get(&k).filter(|v| v.truthy()).cloned() {
                if let Some(be) = self.section_mut().bibentry_mut(key) {
                    be.set_field(&k, v);
                }
            }
        }
    }

    /// A biblatex list option's values (e.g. `labelnamespec`).
    pub fn blx_list(&self, opt: &str, et: Option<&str>) -> Vec<crate::bcf::XVal> {
        match self.cfg.get_blx(None, opt, et, None) {
            Some(BlxVal::List(v)) => v.clone(),
            _ => Vec::new(),
        }
    }
}
