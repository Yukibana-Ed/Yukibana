//! Biber::Input::file::bibtex: reading .bib data sources (decoding, the
//! LaTeX-decoding first pass, the second parse), source maps, and turning
//! Text::BibTeX entries into biber entries with the field handlers.

use std::collections::BTreeMap;
use crate::fxhash::HashMap;

use crate::bcf::{Attrs, SourceMaps};
use crate::biber::{Biber, Fatal};
use crate::btparse::{self, BtEntry, BtError, ErrClass, Macros, MetaType};
use crate::entry::{Entry, Name, NamePart, Names, Value, XDataRef};
use crate::regex::{PerlRegex, quotemeta};
use crate::unicode::{fc, is_space, lc, nfc, nfd};
use crate::utils;

/// The result of reading one .bib file: what `cache_data` keeps.
#[derive(Clone, Debug, Default)]
pub struct FileCache {
    pub data: HashMap<String, BtEntry>,
    pub orig_key_order: Vec<String>,
    pub preamble: Vec<String>,
    /// Tool mode: the file's @COMMENTs (`process_comment`ed).
    pub comments: Vec<String>,
    pub counts: usize,
}

/// The parse of a .bib file, independent of section state, so a session can
/// keep it while the file's bytes and the options it depends on are unchanged.
#[derive(Clone, Debug)]
pub struct ParsedBib {
    pub entries: Vec<BtEntry>,
    pub errors: Vec<BtError>,
    pub macros_before: Macros,
    pub macros_after: Macros,
}

/// Outcome of decoding a data file.
pub enum Decoded {
    Empty,
    NoEntries,
    Text(String),
}

/// The form of the temporary copy Text::BibTeX 0.x parses, or `None` for
/// 2.24, which parses the file itself.
fn tmp_copy(version: crate::version::BiberVersion) -> Option<btparse::TmpCopy> {
    let b = version.behaviour();
    match (b.text_bibtex_0x, b.tmp_copy_nfd) {
        (false, _) => None,
        (true, false) => Some(btparse::TmpCopy::Nfc),
        (true, true) => Some(btparse::TmpCopy::Nfd),
    }
}

/// `preprocess_file` + `parse_decode` + the second parse. `buf` is the
/// decoded file text; `verbs` the verbatim fields; `months` whether to add
/// biber's numeric month macros after the first pass.
/// `version` selects the release's LaTeX decoding (and is part of the
/// session cache key).
pub fn parse_bib(buf: &str, filename: &str, verbs: &[String], decodeset: &str, macros: &mut Macros, months: bool, version: crate::version::BiberVersion) -> ParsedBib {
    let macros_before = macros.clone();
    let mut b = nfd(buf);
    if b.starts_with('\u{feff}') {
        b.remove(0);
    }
    let b = normalise_newlines(&b);
    let tmpname;
    let filename = if version.behaviour().text_bibtex_0x {
        tmpname = tmp_copy_name(filename);
        tmpname.as_str()
    } else {
        filename
    };
    let (first, mut errs1) = btparse::parse_file_as(&b, filename, macros, tmp_copy(version));
    let mut lbuf = String::with_capacity(b.len() + 64);
    let mut curline: i64 = 1;
    fn at_line(lbuf: &mut String, curline: &mut i64, l: i64) {
        if l > *curline {
            for _ in 0..(l - *curline) {
                lbuf.push('\n');
            }
            *curline = l;
        } else if !lbuf.is_empty() && !lbuf.ends_with('\n') {
            lbuf.push(' ');
        }
    }
    fn put(lbuf: &mut String, curline: &mut i64, t: &str) {
        lbuf.push_str(t);
        *curline += t.matches('\n').count() as i64;
    }
    // Before 2.19 preambles, comments and macros are decoded too.
    let meta = |v: &str| -> String {
        if version.behaviour().decode_meta_entries { crate::recode::latex_decode(v, decodeset, version.behaviour().recode) } else { v.to_string() }
    };
    // Before 2.24 the decoded buffer has its own layout (`parse_decode`),
    // so the second parse reports its lines, and `@STRING` definitions are
    // written without separators.
    let legacy = version.behaviour().text_bibtex_0x;
    for e in first.iter().filter(|_| legacy) {
        match e.metatype {
            MetaType::Regular => {
                lbuf.push_str(&format!("@{}{{{},\n", e.etype, e.key.as_deref().unwrap_or("")));
                for f in &e.fields {
                    let mut fv = e.values.get(f).cloned().flatten().unwrap_or_default();
                    if !verbs.iter().any(|v| fc(v) == fc(f)) {
                        fv = crate::recode::latex_decode(&fv, decodeset, version.behaviour().recode);
                    }
                    lbuf.push_str(&format!("  {} = {{{}}},\n", f, fv));
                }
                lbuf.push_str("\n}\n\n");
            }
            MetaType::Preamble => lbuf.push_str(&format!("@PREAMBLE{{\"{}\"}}\n", meta(e.value.as_deref().unwrap_or("")))),
            MetaType::Comment => lbuf.push_str(&format!("@COMMENT{{{}}}\n", meta(e.value.as_deref().unwrap_or("")))),
            MetaType::MacroDef => {
                lbuf.push_str("@STRING{");
                for f in &e.fields {
                    lbuf.push_str(&format!("{} = {{{}}}", f, meta(&e.values.get(f).cloned().flatten().unwrap_or_default())));
                }
                lbuf.push_str("}\n");
            }
            MetaType::Unknown => {}
        }
    }
    for e in first.iter().filter(|_| !legacy) {
        at_line(&mut lbuf, &mut curline, e.line);
        match e.metatype {
            MetaType::Regular => {
                put(&mut lbuf, &mut curline, &format!("@{}{{{},", e.etype, e.key.as_deref().unwrap_or("")));
                for f in &e.fields {
                    let mut fv = e.values.get(f).cloned().flatten().unwrap_or_default();
                    if !verbs.iter().any(|v| fc(v) == fc(f)) {
                        fv = crate::recode::latex_decode(&fv, decodeset, version.behaviour().recode);
                    }
                    at_line(&mut lbuf, &mut curline, e.field_line(f));
                    put(&mut lbuf, &mut curline, &format!("  {} = {{{}}},", f, fv));
                }
                put(&mut lbuf, &mut curline, "}");
            }
            MetaType::Preamble => put(&mut lbuf, &mut curline, &format!("@PREAMBLE{{\"{}\"}}", meta(e.value.as_deref().unwrap_or("")))),
            MetaType::Comment => put(&mut lbuf, &mut curline, &format!("@COMMENT{{{}}}", meta(e.value.as_deref().unwrap_or("")))),
            MetaType::MacroDef => {
                put(&mut lbuf, &mut curline, "@STRING{");
                let mut sep = "";
                for f in &e.fields {
                    if !sep.is_empty() {
                        at_line(&mut lbuf, &mut curline, e.field_line(f));
                    }
                    put(&mut lbuf, &mut curline, &format!("{}{} = {{{}}}", sep, f, meta(&e.values.get(f).cloned().flatten().unwrap_or_default())));
                    sep = ",";
                }
                put(&mut lbuf, &mut curline, "}");
            }
            MetaType::Unknown => {}
        }
    }
    if !legacy {
        put(&mut lbuf, &mut curline, "\n");
    }
    if months {
        add_months(macros);
    }
    let (second, errs2) = btparse::parse_file(&lbuf, filename, macros);
    errs1.list.extend(errs2.list);
    ParsedBib { entries: second, errors: errs1.list, macros_before, macros_after: macros.clone() }
}

/// The UTF-8 copy of a data source that biber before 2.24 has
/// Text::BibTeX parse (`preprocess_file`), as its messages name it:
/// `<TMPDIR>/biber_tmp_XXXX/<md5_hex of the NFC file name>_<pid>.utf8`.
/// The directory's random part and the process id are fixed here
/// (`/tmp/biber_tmp_XXXX/…_0.utf8`) so that output is deterministic.
pub fn tmp_copy_name(filename: &str) -> String {
    let base = filename.rsplit('/').next().unwrap_or(filename);
    format!("/tmp/biber_tmp_XXXX/{}_0.utf8", crate::utils::md5_hex(&nfc(base)))
}

/// Biber's `%MONTHS` macros.
pub fn add_months(m: &mut Macros) {
    for (k, v) in [("jan", "1"), ("feb", "2"), ("mar", "3"), ("apr", "4"), ("may", "5"), ("jun", "6"), ("jul", "7"), ("aug", "8"), ("sep", "9"), ("oct", "10"), ("nov", "11"), ("dec", "12")] {
        m.add(None, k, Some(v.to_string()), None, 0);
    }
}

fn normalise_newlines(s: &str) -> String {
    // s/\R/\n/g
    let mut o = String::with_capacity(s.len());
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        match c {
            '\r' => {
                if it.peek() == Some(&'\n') {
                    it.next();
                }
                o.push('\n');
            }
            '\u{0B}' | '\u{0C}' | '\u{85}' | '\u{2028}' | '\u{2029}' => o.push('\n'),
            _ => o.push(c),
        }
    }
    o
}

fn months_map(m: &str) -> Option<&'static str> {
    Some(match m {
        "jan" => "1",
        "feb" => "2",
        "mar" => "3",
        "apr" => "4",
        "may" => "5",
        "jun" => "6",
        "jul" => "7",
        "aug" => "8",
        "sep" => "9",
        "oct" => "10",
        "nov" => "11",
        "dec" => "12",
        _ => return None,
    })
}

/// `_hack_month`.
pub fn hack_month(m: &str) -> String {
    let t = m.trim_start_matches(is_space);
    let l = lc(t);
    for p in ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"] {
        if l.starts_with(p) {
            return months_map(p).unwrap_or("").to_string();
        }
    }
    m.to_string()
}

/// Where biber's Perl modules are when a message quotes a Perl source
/// location (`die` text): the TeX Live 2026 biber's PAR cache as the oracle
/// unpacks it for root. Real installations differ (a per-user cache dir).
pub const PERL_LIB: &str = "/opt/biber/2026/par-cache/inc/lib";

impl Biber<'_> {
    /// `extract_entries`: read a data source for the current section and
    /// create entries for the wanted keys. Returns the keys not found.
    pub fn extract_entries(&mut self, filename: &str, encoding: &str, keys: Vec<String>) -> Result<Vec<String>, Fatal> {
        let mut rkeys = keys.clone();
        let Some(bytes) = self.files.read(filename) else {
            // locate_data_file failure
            self.error(&format!("Cannot find '{}'!", filename))?;
            return Ok(rkeys);
        };
        if bytes.is_empty() {
            self.warn(&format!("Data source '{}' is empty, ignoring", filename), None);
            return Ok(rkeys);
        }
        let strict = self.version.behaviour().utf8_strict_read;
        let cenc = if encoding == "ascii" && !strict { "UTF-8".to_string() } else { encoding.to_string() };
        let text = match crate::encoding::find(&cenc) {
            Some(enc) if strict && enc.is_utf8() => match crate::encoding::decode_utf8_strict(&bytes) {
                Ok(t) => t,
                Err(m) => {
                    self.error(&format!("Data file '{}' cannot be read in encoding '{}': {} at /biber-rs/inc/lib/File/Slurper.pm line 59.\n", filename, cenc, m))?;
                    return Ok(rkeys);
                }
            },
            Some(enc) => match crate::encoding::decode(enc, &bytes) {
                Ok(t) => t,
                Err(m) => {
                    self.error(&format!("Data file '{}' cannot be read in encoding '{}': {} at {}/Biber/Utils.pm line 189.\n", filename, cenc, m, PERL_LIB))?;
                    return Ok(rkeys);
                }
            },
            None => {
                self.error(&format!("Data file '{}' cannot be read in encoding '{}': Unknown encoding '{}' at {}/Biber/Utils.pm line 189.\n", filename, cenc, cenc, PERL_LIB))?;
                return Ok(rkeys);
            }
        };
        if !text.contains('@') {
            self.warn(&format!("Data source '{}' contains no BibTeX entries/macros, ignoring", filename), None);
            return Ok(rkeys);
        }
        let smaps: Vec<SourceMaps> = self.bibtex_sourcemaps();
        let mut tberrors: Vec<BtError> = Vec::new();
        let first_time = !self.bibcache.contains_key(filename);
        if first_time {
            self.cache_data(filename, &text, &mut tberrors)?;
        }
        // Name and list splitting while entries are created adds to the
        // same list, after the parse's errors.
        let outer = self.tberrors.replace(tberrors);
        let secnum = self.cur_secnum();
        let mut fcache = self.bibcache.remove(filename).unwrap_or_default();
        fcache.counts += 1;
        if self.section().allkeys {
            let mut seen = crate::fxhash::HashSet::default();
            let keys: Vec<String> = fcache.orig_key_order.iter().filter(|k| seen.insert((*k).clone())).cloned().collect();
            for key in keys {
                let entry = fcache.data.get(&key).cloned();
                self.section_mut().keytods.insert(key.clone(), filename.to_string());
                if let Some(entry) = entry {
                    if !self.create_entry(&key, entry, filename, &smaps, &mut rkeys)? {
                        fcache.orig_key_order.retain(|k| *k != key);
                    }
                }
            }
            let aliases: Vec<(String, String)> = self.citekey_aliases_cache.iter().map(|(a, k)| (a.clone(), k.clone())).collect();
            for (a, k) in aliases {
                self.section_mut().citekey_alias.insert(a, k);
            }
            let ok = fcache.orig_key_order.clone();
            self.section_mut().add_citekeys(&ok);
            if !self.section().dynamic_sets.is_empty() {
                let dk = self.section().dynamic_set_keys();
                self.section_mut().add_citekeys(&dk);
            }
        } else {
            for wanted in keys.iter() {
                self.section_mut().keytods.insert(wanted.clone(), filename.to_string());
                if let Some(entry) = fcache.data.get(wanted).cloned() {
                    if !self.section().bibentries.contains_key(wanted) && !self.create_entry(wanted, entry, filename, &smaps, &mut rkeys)? {
                        self.section_mut().del_citekey(wanted);
                        fcache.orig_key_order.retain(|k| k != wanted);
                        self.warn(&format!("Entry with key '{}' in section '{}' is cited and found but not created{}", wanted, secnum, if self.version.behaviour().text_bibtex_0x { " (likely due to sourcemap)" } else { "" }), None);
                    }
                    rkeys.retain(|k| k != wanted);
                } else if let Some(rk) = self.citekey_aliases_cache.get(wanted).cloned() {
                    self.section_mut().citekey_alias.insert(wanted.clone(), rk.clone());
                    if !self.section().bibentries.contains_key(&rk) {
                        if let Some(entry) = self.globalds.get(&rk).cloned() {
                            if !self.create_entry(&rk, entry, filename, &smaps, &mut rkeys)? {
                                self.section_mut().del_citekey(wanted);
                                fcache.orig_key_order.retain(|k| *k != rk);
                                self.warn(&format!("Entry with key '{}' in section '{}' is cited and found but not created{}", rk, secnum, if self.version.behaviour().text_bibtex_0x { " (likely due to sourcemap)" } else { "" }), None);
                            }
                            if self.section().has_cited_citekey(wanted) {
                                self.section_mut().add_citekeys(&[rk.clone()]);
                            }
                        }
                    }
                    rkeys.retain(|k| k != wanted);
                } else if let Some(okey) = self.section().has_badcasekey(wanted) {
                    self.warn(&format!("Possible typo (case mismatch) between citation and datasource keys: '{}' and '{}' in file '{}'", wanted, okey, filename), None);
                }
            }
        }
        let tberrors = std::mem::replace(&mut self.tberrors, outer).unwrap_or_default();
        for err in tberrors {
            if err.is_fatal() {
                continue;
            }
            if err.message.starts_with("overriding existing definition of macro") {
                continue;
            }
            match err.class.severity() {
                "error" => self.error(&format!("BibTeX subsystem: {}", err.as_string()))?,
                "warning" => self.warn(&format!("BibTeX subsystem: {}", err.as_string()), None),
                _ => {}
            }
        }
        if fcache.counts < 2 && !fcache.preamble.is_empty() {
            self.preamble.extend(fcache.preamble.iter().cloned());
        }
        if self.cfg.flag("tool") && fcache.counts < 2 {
            self.comments.extend(fcache.comments.iter().cloned());
        }
        self.bibcache.insert(filename.to_string(), fcache);
        Ok(rkeys)
    }

    fn bibtex_sourcemaps(&self) -> Vec<SourceMaps> {
        let mut out = Vec::new();
        if let Some(sm) = &self.cfg.sourcemap {
            out.extend(sm.iter().filter(|m| m.datatype == "bibtex" && m.level == "user").cloned());
            out.extend(sm.iter().filter(|m| m.datatype == "bibtex" && m.level == "style").cloned());
            if let Some(m) = sm.iter().find(|m| m.datatype == "bibtex" && m.level == "driver") {
                out.push(m.clone());
            }
        }
        out
    }

    /// `cache_data`: parse a file (or take the session's parse) and record
    /// its entries, aliases and preamble.
    fn cache_data(&mut self, filename: &str, text: &str, tberrors: &mut Vec<BtError>) -> Result<(), Fatal> {
        let verbs = self.dm.helpers.verbs.clone();
        let decodeset = self.cfg.gets("decodecharsset").to_string();
        let months = !self.cfg.flag("nostdmacros");
        let parsed = self.parse_cached(filename, text, &verbs, &decodeset, months);
        tberrors.extend(parsed.errors.iter().cloned());
        let mut fc_ = FileCache::default();
        let xsvsep = PerlRegex::new(self.cfg.gets("xsvsep")).unwrap_or_else(|_| PerlRegex::new(r"\s*,\s*").expect("static"));
        for entry in parsed.entries {
            match entry.metatype {
                MetaType::Preamble => {
                    fc_.preamble.push(entry.value.clone().unwrap_or_default());
                    continue;
                }
                MetaType::Comment => {
                    if self.cfg.flag("tool") && !self.cfg.flag("strip_comments") {
                        fc_.comments.push(utils::process_comment(entry.value.as_deref().unwrap_or("")));
                    }
                    continue;
                }
                MetaType::MacroDef => {
                    for f in &entry.fields {
                        if let Some(v) = entry.get(f) {
                            self.rstrings.insert(v.to_string(), f.clone());
                        }
                    }
                    continue;
                }
                MetaType::Unknown => continue,
                MetaType::Regular => {}
            }
            let key = match &entry.key {
                Some(k) if !k.is_empty() && k != "0" => k.clone(),
                _ => {
                    let shown = if self.version.behaviour().text_bibtex_0x { tmp_copy_name(filename) } else { filename.to_string() };
                    self.warn(&format!("Invalid or undefined BibTeX entry key in file '{}', skipping ...", shown), None);
                    continue;
                }
            };
            if self.citekey_aliases_cache.contains_key(&key) {
                self.warn(&format!("Citekey alias '{}' is also a real entry key, skipping ...", key), None);
                self.citekey_aliases_cache.remove(&key);
            }
            if let Some(ids) = entry.get("ids").filter(|s| !s.is_empty() && *s != "0") {
                for id in xsvsep.split(ids) {
                    if id == key {
                        self.warn(&format!("BAD RECURSION! Entry alias '{}' is identical to the entry key, skipping ...", id), None);
                        continue;
                    }
                    if self.section().everykey.contains(&id) {
                        self.warn(&format!("Entry alias '{}' is also a real entry key, skipping ...", id), None);
                        continue;
                    }
                    if let Some(other) = self.citekey_aliases_cache.get(&id).cloned() {
                        if other != key {
                            self.warn(&format!("Entry alias '{}' already has an alias '{}', skipping ...", id, other), None);
                        }
                    } else {
                        self.citekey_aliases_cache.insert(id, key.clone());
                    }
                }
            }
            if let Some(okey) = self.section().has_badcasekey(&key) {
                self.warn(&format!("Possible typo (case mismatch) between datasource keys: '{}' and '{}' in file '{}'", key, okey, filename), None);
            }
            if self.section().everykey.contains(&key) && !self.cfg.flag("noskipduplicates") {
                self.warn(&format!("Duplicate entry key: '{}' in file '{}', skipping ...", key, filename), None);
                continue;
            } else {
                if self.section().everykey.contains(&key) {
                    self.warn(&format!("Duplicate entry key: '{}' in file '{}'", key, filename), None);
                }
                self.section_mut().add_everykey(&key);
            }
            if !entry.status {
                self.warn(&format!("Entry {} does not parse correctly", key), None);
                continue;
            }
            self.globalds.insert(key.clone(), entry.clone());
            fc_.data.insert(key.clone(), entry);
            fc_.orig_key_order.push(key);
        }
        self.bibcache.insert(filename.to_string(), fc_);
        Ok(())
    }

    fn parse_cached(&mut self, filename: &str, text: &str, verbs: &[String], decodeset: &str, months: bool) -> ParsedBib {
        let key = crate::session::parse_key(filename, text, verbs, decodeset, months, self.version);
        if let Some(store) = self.parse_store.as_mut() {
            if let Some(p) = store.get(&key) {
                if p.macros_before == self.macros {
                    self.macros = p.macros_after.clone();
                    return p.clone();
                }
            }
        }
        let p = parse_bib(text, filename, verbs, decodeset, &mut self.macros, months, self.version);
        if let Some(store) = self.parse_store.as_mut() {
            store.insert(key, p.clone());
        }
        p
    }

    /// `create_entry`: apply source maps to a copy of the Text::BibTeX entry
    /// and create the biber entry (and any new entries the maps make).
    fn create_entry(&mut self, key: &str, entry: BtEntry, datasource: &str, smaps: &[SourceMaps], rkeys: &mut Vec<String>) -> Result<bool, Fatal> {
        if entry.metatype != MetaType::Regular {
            return Ok(true);
        }
        let secnum = self.cur_secnum();
        let mut entry = entry;
        let mut newentries: Vec<(String, BtEntry)> = Vec::new();
        for smap in smaps {
            let level = smap.level.clone();
            let smap_over = smap.map_overwrite.as_deref().is_some_and(|v| utils::bool_norm(v) || v == "1");
            for map in &smap.maps {
                if let Some(rs) = &map.refsection {
                    if utils::perl_num(rs) != utils::perl_num(&secnum) {
                        continue;
                    }
                }
                let et = fc(&entry.etype);
                if !map.per_type.is_empty() && !map.per_type.iter().any(|t| fc(t) == et) {
                    continue;
                }
                if map.per_nottype.iter().any(|t| fc(t) == et) {
                    continue;
                }
                let test_path = if datasource.starts_with('/') { datasource.rsplit('/').next().unwrap_or(datasource).to_string() } else { datasource.to_string() };
                if !map.per_datasource.is_empty() && !map.per_datasource.iter().any(|d| *d == test_path) {
                    continue;
                }
                let map_over = map.map_overwrite.as_deref().map(|v| v == "1" || utils::bool_norm(v));
                let overwrite = map_over.unwrap_or(smap_over);
                let mut last_type = entry.etype.clone();
                let mut last_field: Option<String> = None;
                let mut last_fieldval: Option<String> = None;
                let mut imatches: Vec<Option<String>> = Vec::new();
                let maploop: Vec<Option<String>> = match &map.map_foreach {
                    Some(fe) => {
                        let legacy = self.version.behaviour().legacy_sourcemap_loop;
                        let fek = if self.version.behaviour().foreach_set_case_sensitive { fe.clone() } else { fc(fe) };
                        if let Some(ds) = self.dfs.get(&fek) {
                            ds.iter().cloned().map(Some).collect()
                        } else if let Some(v) = entry.get(&fc(fe)).filter(|v| !legacy || utils::perl_true(v)) {
                            utils::split_comma(v).into_iter().map(Some).collect()
                        } else if self.dm.is_field(&fc(fe)) && !legacy {
                            Vec::new()
                        } else {
                            utils::split_comma(fe).into_iter().map(Some).collect()
                        }
                    }
                    None => vec![None],
                };
                'map: for ml in &maploop {
                    // Before 2.24 maploopreplace() returned the string untouched
                    // unless the loop value was true ($MAPLOOP and $MAPUNIQ too)
                    let ml = ml.as_deref();
                    let ml = if self.version.behaviour().legacy_sourcemap_loop { MapLoop::Legacy(ml.filter(|m| utils::perl_true(m))) } else { MapLoop::Value(ml) };
                    let mut mapuniqval: Option<String> = None;
                    for step in &map.steps {
                        let g = |k: &str| step.get(k).map(String::as_str);
                        let flag = |k: &str| step.get(k).is_some_and(|v| utils::bool_norm(v) || v == "1");
                        let mlr = |k: &str, uv: &mut Option<String>, cnt: &mut u64| -> Option<String> { g(k).map(|s| maploopreplace(s, ml, uv, cnt)) };
                        if flag("map_entry_null") {
                            for (k, e) in std::mem::take(&mut newentries) {
                                self.create_entry_inner(&k, e)?;
                            }
                            return Ok(false);
                        }
                        let mut cnt = self.mapuniqcount;
                        if let Some(newkey) = mlr("map_entry_new", &mut mapuniqval, &mut cnt).filter(|s| !s.is_empty()) {
                            let newkey = subst_captures(&newkey, &imatches, false);
                            let Some(newtype) = mlr("map_entry_newtype", &mut mapuniqval, &mut cnt).filter(|s| !s.is_empty()) else {
                                self.mapuniqcount = cnt;
                                self.warn(&format!("Source mapping (type={}, key={}): Missing type for new entry '{}', skipping step ...", level, key, newkey), None);
                                continue;
                            };
                            let ne = BtEntry {
                                metatype: MetaType::Regular,
                                etype: newtype,
                                key: Some(newkey.clone()),
                                fields: Vec::new(),
                                values: HashMap::default(),
                                lines: HashMap::default(),
                                line: 0,
                                value: None,
                                status: true,
                            };
                            rkeys.retain(|k| *k != newkey);
                            if flag("map_entry_nocite") {
                                self.section_mut().add_nocite(&newkey);
                                self.section_mut().add_citekeys(&[newkey.clone()]);
                            }
                            if self.section().allkeys {
                                self.section_mut().add_citekeys(&[newkey.clone()]);
                            }
                            newentries.retain(|(k, _)| *k != newkey);
                            newentries.push((newkey, ne));
                        }
                        if let Some(clonekey) = mlr("map_entry_clone", &mut mapuniqval, &mut cnt).filter(|s| !s.is_empty()) {
                            let clonekey = subst_captures(&clonekey, &imatches, false);
                            rkeys.retain(|k| *k != clonekey);
                            if flag("map_entry_nocite") {
                                self.section_mut().add_nocite(&clonekey);
                                self.section_mut().add_citekeys(&[clonekey.clone()]);
                            }
                            if self.section().allkeys {
                                self.section_mut().add_citekeys(&[clonekey.clone()]);
                            }
                            let mut ce = entry.clone();
                            ce.key = Some(clonekey.clone());
                            newentries.retain(|(k, _)| *k != clonekey);
                            newentries.push((clonekey, ce));
                        }
                        let target_key = mlr("map_entrytarget", &mut mapuniqval, &mut cnt).filter(|s| !s.is_empty()).map(|t| subst_captures(&t, &imatches, false));
                        self.mapuniqcount = cnt;
                        let tidx: Option<usize> = match &target_key {
                            Some(tk) => match newentries.iter().position(|(k, _)| k == tk) {
                                Some(i) => Some(i),
                                None => {
                                    self.warn(&format!("Source mapping (type={}, key={}): Dynamically created entry target '{}' does not exist skipping step ...", level, key, tk), None);
                                    continue;
                                }
                            },
                            None => None,
                        };
                        let mut cnt = self.mapuniqcount;
                        let r = self.apply_step(
                            step,
                            ml,
                            &mut mapuniqval,
                            &mut cnt,
                            match tidx {
                                Some(i) => &mut newentries[i].1,
                                None => &mut entry,
                            },
                            key,
                            overwrite,
                            &mut last_type,
                            &mut last_field,
                            &mut last_fieldval,
                            &mut imatches,
                        );
                        self.mapuniqcount = cnt;
                        match r {
                            StepResult::Continue => {}
                            StepResult::NextStep => continue,
                            StepResult::NextMap => continue 'map,
                        }
                    }
                }
            }
        }
        let crret = self.create_entry_inner(key, entry)?;
        for (k, e) in newentries {
            self.create_entry_inner(&k, e)?;
        }
        Ok(crret)
    }

    #[allow(clippy::too_many_arguments)]
    fn apply_step(
        &mut self,
        step: &Attrs,
        ml: MapLoop,
        uv: &mut Option<String>,
        cnt: &mut u64,
        etarget: &mut BtEntry,
        key: &str,
        overwrite: bool,
        last_type: &mut String,
        last_field: &mut Option<String>,
        last_fieldval: &mut Option<String>,
        imatches: &mut Vec<Option<String>>,
    ) -> StepResult {
        let g = |k: &str| step.get(k).map(String::as_str);
        let flag = |k: &str| step.get(k).is_some_and(|v| v == "1" || utils::bool_norm(v));
        let final_ = flag("map_final");
        let fail = if final_ { StepResult::NextMap } else { StepResult::NextStep };
        macro_rules! mlr {
            ($k:expr) => {
                g($k).map(|s| maploopreplace(s, ml, uv, cnt))
            };
        }
        if let Some(ts) = mlr!("map_type_source").filter(|s| !s.is_empty()) {
            let ts = fc(&ts);
            if etarget.etype != ts {
                return fail;
            }
            *last_type = etarget.etype.clone();
            if let Some(tt) = mlr!("map_type_target") {
                etarget.etype = fc(&tt);
            } else if self.version.behaviour().legacy_sourcemap_loop {
                // fc(maploopreplace(undef)): the type becomes empty
                etarget.etype = String::new();
            }
        }
        let mut fieldcontinue = false;
        let mut fieldsource: Option<String> = None;
        if let Some(nf) = mlr!("map_notfield").filter(|s| !s.is_empty()) {
            if etarget.exists(&fc(&nf)) {
                return fail;
            }
            fieldcontinue = true;
        }
        let sec = self.section();
        if flag("map_entrykey_citedornocited") && !sec.is_specificcitekey(key) {
            return fail;
        }
        if flag("map_entrykey_cited") && !sec.is_cite(key) {
            return fail;
        }
        if flag("map_entrykey_nocited") && (sec.is_cite(key) || (!sec.is_nocite(key) && !sec.allkeys_nocite)) {
            return fail;
        }
        if flag("map_entrykey_allnocited") && !sec.allkeys_nocite {
            return fail;
        }
        if flag("map_entrykey_starnocited") && (!sec.allkeys_nocite || sec.is_cite(key) || sec.is_nocite(key)) {
            return fail;
        }
        if let Some(fs) = mlr!("map_field_source").filter(|s| !s.is_empty()) {
            let fs = fc(&fs);
            if !(fs == "entrykey" || etarget.exists(&fs)) {
                return fail;
            }
            fieldsource = Some(fs);
            fieldcontinue = true;
        }
        if fieldcontinue {
            *last_field = fieldsource.clone();
            *last_fieldval = match &fieldsource {
                None => None,
                Some(f) if f == "entrykey" => etarget.key.clone(),
                Some(f) => etarget.get(f).map(str::to_string),
            };
            let lfv = last_fieldval.clone().unwrap_or_default();
            let mut negmatch = false;
            let mut ci = false;
            let mut map_match = g("map_match").map(str::to_string);
            if let Some(nm) = g("map_notmatch").or(g("map_notmatchi")).filter(|s| !s.is_empty()) {
                map_match = Some(nm.to_string());
                negmatch = true;
            }
            if let Some(mi) = g("map_matchi").or(g("map_notmatchi")).filter(|s| !s.is_empty()) {
                map_match = Some(mi.to_string());
                ci = true;
            }
            let mut cis = false;
            let mut map_matches = g("map_matches").map(str::to_string);
            if let Some(mis) = g("map_matchesi").filter(|s| !s.is_empty()) {
                map_matches = Some(mis.to_string());
                cis = true;
            }
            // Fixed matches arrived in 2.17.
            if let Some(ms) = map_matches.filter(|s| !s.is_empty() && self.version.behaviour().map_matches) {
                let msv = utils::split_comma(&ms);
                let rsv = utils::split_comma(g("map_replace").unwrap_or(""));
                if msv.len() != rsv.len() {
                    return StepResult::NextStep;
                }
                for (m, r) in msv.iter().zip(rsv.iter()) {
                    if (cis && fc(&lfv) == fc(m)) || lfv == *m {
                        if let Some(f) = &fieldsource {
                            etarget.set(f, nfd(r));
                        }
                    }
                }
            }
            if let Some(m) = map_match.map(|s| maploopreplace(&s, ml, uv, cnt)).filter(|s| !s.is_empty()) {
                if g("map_replace").is_some() {
                    if fieldsource.as_deref() == Some("entrykey") {
                        return StepResult::NextStep;
                    }
                    let r = maploopreplace(g("map_replace").unwrap_or(""), ml, uv, cnt);
                    let nv = ireplace(self, &lfv, &m, &r, ci);
                    if let Some(f) = &fieldsource {
                        etarget.set(f, nfd(&nfc(&nv)));
                    }
                } else {
                    let m2 = subst_captures(&m, imatches, true);
                    let res = imatch(&lfv, &m2, negmatch, ci);
                    if res.is_empty() {
                        return fail;
                    }
                    *imatches = res;
                }
            }
            if let Some(t) = mlr!("map_field_target").filter(|s| !s.is_empty()) {
                let t = fc(&t);
                if fieldsource.as_deref() == Some("entrykey") {
                    return StepResult::NextStep;
                }
                if etarget.exists(&t) && !overwrite {
                    return StepResult::NextStep;
                }
                if let Some(f) = &fieldsource {
                    let v = etarget.get(f).unwrap_or("").to_string();
                    etarget.set(&t, v);
                    etarget.delete(f);
                }
            }
        }
        if let Some(field) = mlr!("map_field_set").filter(|s| !s.is_empty()) {
            let field = fc(&field);
            if flag("map_null") {
                etarget.delete(&field);
            } else {
                if etarget.exists(&field) && !overwrite {
                    return fail;
                }
                let strict = flag("map_appendstrict");
                let orig = if flag("map_append") || strict { etarget.get(&field).filter(|v| !v.is_empty() && *v != "0").unwrap_or("").to_string() } else { String::new() };
                if flag("map_origentrytype") {
                    if last_type.is_empty() || last_type == "0" {
                        return StepResult::NextStep;
                    }
                    etarget.set(&field, nfd(&utils::appendstrict_check(strict, &orig, last_type)));
                } else if flag("map_origfieldval") {
                    let Some(lfv) = last_fieldval.clone().filter(|v| !v.is_empty() && v != "0") else {
                        return StepResult::NextStep;
                    };
                    etarget.set(&field, nfd(&utils::appendstrict_check(strict, &orig, &lfv)));
                } else if flag("map_origfield") {
                    let Some(lf) = last_field.clone().filter(|v| !v.is_empty() && v != "0") else {
                        return StepResult::NextStep;
                    };
                    etarget.set(&field, nfd(&utils::appendstrict_check(strict, &orig, &lf)));
                } else {
                    let fv = mlr!("map_field_value").unwrap_or_default();
                    let fv = subst_captures(&fv, imatches, false);
                    etarget.set(&field, nfd(&nfc(&utils::appendstrict_check(strict, &orig, &fv))));
                }
            }
        }
        StepResult::Continue
    }

    /// `_create_entry`: run the field handlers and add the entry.
    pub fn create_entry_inner(&mut self, k: &str, e: BtEntry) -> Result<bool, Fatal> {
        let secnum = self.cur_secnum();
        let ds = self.section().keytods.get(k).cloned().unwrap_or_default();
        let mut be = Entry::default();
        be.set_field("citekey", Value::Str(k.to_string()));
        be.set_field("entrytype", Value::Str(fc(&e.etype)));
        let xsvsep = PerlRegex::new(self.cfg.gets("xsvsep")).unwrap_or_else(|_| PerlRegex::new(r"\s*,\s*").expect("static"));
        let fields = e.fields.clone();
        for f in &fields {
            let fcf = fc(f);
            if fcf == "options" {
                let v = e.get(f).unwrap_or("").to_string();
                let opts = xsvsep.split(&v);
                self.process_entry_options(k, &opts, &secnum);
            }
            if self.dm.is_field(&fcf) {
                if e.get(f).is_some_and(|v| !v.is_empty()) {
                    match self.handle_field(&mut be, &e, f, k, &ds)? {
                        HandlerOut::Skip => return Ok(false),
                        HandlerOut::Value(v) => be.set_datafield(&fcf, v),
                        HandlerOut::None => {}
                    }
                }
            } else if self.cfg.flag("validate_datamodel") {
                let et = e.etype.clone();
                self.warn(&format!("Datamodel: {} entry '{}' ({}): Field '{}' invalid in data model - ignoring", et, k, ds, f), Some(&mut be));
            }
        }
        be.set_field("datatype", Value::Str("bibtex".into()));
        self.section_mut().bibentries.insert(k.to_string(), be);
        Ok(true)
    }

    /// `process_entry_options`.
    pub fn process_entry_options(&mut self, citekey: &str, options: &[String], secnum: &str) {
        static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        let r = R.get_or_init(|| regex::Regex::new(r"\s+=\s+").expect("static"));
        for o in options {
            let o = r.replace_all(o, "=").into_owned();
            let (name, val) = match o.split_once('=') {
                Some((a, b)) if !b.is_empty() => (a.to_string(), b.to_string()),
                Some((a, _)) => (a.to_string(), "1".to_string()),
                None => (o.clone(), "1".to_string()),
            };
            if name.is_empty() {
                continue;
            }
            let input = self.cfg.scopes.scopeopt.get("ENTRY").and_then(|m| m.get(&lc(&name))).and_then(|s| s.backendin.clone());
            for (on, ov) in self.expand_option_input(&name, &val, input.as_deref()) {
                self.cfg.set_blx(Some(secnum), &on, crate::config::BlxVal::Str(ov), Some(("ENTRY", citekey)));
            }
        }
    }

    /// `expand_option_input`.
    pub fn expand_option_input(&self, opt: &str, val: &str, backendin: Option<&str>) -> Vec<(String, String)> {
        let val = self.cfg.map_boolean_tonum(opt, val);
        let Some(bin) = backendin.filter(|b| !b.is_empty()) else {
            return vec![(opt.to_string(), val)];
        };
        let parts = utils::split_comma(bin);
        if parts.iter().any(|p| p.contains('=')) {
            let mut out = Vec::new();
            // Perl iterates a hash here; order does not matter for option setting
            for p in parts {
                let Some((k, v)) = p.trim().split_once('=') else { continue };
                let subval = self.cfg.map_boolean_tonum(k, v);
                if val.is_empty() || val == "0" {
                    if self.cfg.scopes.is_boolean(k) {
                        out.push((k.to_string(), if subval.is_empty() || subval == "0" { "1".into() } else { "0".into() }));
                    }
                } else {
                    out.push((k.to_string(), subval));
                }
            }
            out
        } else {
            parts.into_iter().map(|k| (k, val.clone())).collect()
        }
    }

    fn handle_field(&mut self, be: &mut Entry, e: &BtEntry, field: &str, key: &str, ds: &str) -> Result<HandlerOut, Fatal> {
        let fcf = fc(field);
        let value = e.get(field).unwrap_or("").to_string();
        let ann = &self.cfg.gets("annotation_marker").to_string();
        let nam = &self.cfg.gets("named_annotation_marker").to_string();
        if is_annotation_field(&fcf, ann, nam) {
            self.handle_annotation(be, &fcf, &value, key, ann, nam);
            return Ok(HandlerOut::None);
        }
        let ft = self.dm.get_fieldtype(&fcf).unwrap_or("").to_string();
        let fmt = self.dm.get_fieldformat(&fcf).unwrap_or("default").to_string();
        let fmt = if fmt.is_empty() { "default".to_string() } else { fmt };
        let dt = self.dm.get_datatype(&fcf).unwrap_or("").to_string();
        match (ft.as_str(), fmt.as_str(), dt.as_str()) {
            ("field", "default", "date") => {
                self.handle_datetime(be, e, field, key, ds);
                Ok(HandlerOut::None)
            }
            ("field", "default", "range") => Ok(self.handle_range(be, field, &value, key)),
            ("field", "default", "verbatim" | "uri") => {
                self.add_xdata_ref(be, field, &value, None);
                Ok(HandlerOut::Value(Value::Str(value)))
            }
            ("field", "default", _) => Ok(self.handle_literal(be, field, &value, key)),
            ("field", "xsv", _) => {
                let sep = PerlRegex::new(self.cfg.gets("xsvsep")).unwrap_or_else(|_| PerlRegex::new(r"\s*,\s*").expect("static"));
                let v = sep.split(&value);
                if field == "xdata" {
                    be.xdatarefs.push(XDataRef { reffield: "xdata".into(), refposition: 0, xdataentries: v.clone(), xdatafield: None, xdataposition: "0".into(), resolved: false });
                } else {
                    for (i, x) in v.iter().enumerate() {
                        self.add_xdata_ref(be, field, x, Some(i));
                    }
                }
                Ok(HandlerOut::Value(Value::List(v)))
            }
            ("list", _, "name") => self.handle_name(be, e, field, &value, key),
            ("list", _, "uri") => {
                let items = self.split_list_items(e, field, &value);
                for (i, x) in items.iter().enumerate() {
                    self.add_xdata_ref(be, field, x, Some(i));
                }
                Ok(HandlerOut::Value(Value::List(items)))
            }
            ("list", _, _) => {
                let items: Vec<String> = self.split_list_items(e, field, &value).into_iter().map(|x| self.remove_outer(&x).1).collect();
                for (i, x) in items.iter().enumerate() {
                    self.add_xdata_ref(be, field, x, Some(i));
                }
                Ok(HandlerOut::Value(Value::List(items)))
            }
            _ => Ok(HandlerOut::None),
        }
    }

    fn split_list_items(&mut self, e: &BtEntry, field: &str, value: &str) -> Vec<String> {
        let mut errs = btparse::Errors::default();
        let sep = self.cfg.gets("listsep").to_string();
        let v = if self.version.behaviour().text_bibtex_0x {
            btparse::split_list(&mut errs, &nfc(value), &sep, None, 0, "substring")
        } else {
            btparse::split_list(&mut errs, &nfc(value), &sep, Some(&self.cur_filename(e)), e.field_line(field), "list item")
        };
        self.report_bt_errors(errs);
        v.into_iter().map(|x| nfd(&x.unwrap_or_default())).collect()
    }

    fn cur_filename(&self, _e: &BtEntry) -> String {
        self.cur_datasource.clone()
    }

    /// Errors raised while splitting names and lists go through the
    /// Text::BibTeX error handler, which biber has made local to
    /// `extract_entries`: there they join the parse's errors, reported once
    /// the data source is read (so a parse error, which exits, hides
    /// them). Outside it they would go to STDERR and are dropped.
    fn report_bt_errors(&mut self, errs: btparse::Errors) {
        if let Some(list) = self.tberrors.as_mut() {
            list.extend(errs.list);
        }
    }

    /// `add_xdata_ref`: record a granular XDATA reference. Returns true if
    /// the value is one.
    pub fn add_xdata_ref(&mut self, be: &mut Entry, reffield: &str, value: &str, pos: Option<usize>) -> bool {
        let xnamesep = self.cfg.gets("xnamesep").to_string();
        let marker = self.cfg.gets("xdatamarker").to_string();
        let re = PerlRegex::with_flags(&format!(r"^{}{}(\S+)$", marker, xnamesep), true);
        let Ok(re) = re else { return false };
        let Some(c) = re.captures(value) else { return false };
        let xref = c.get(1).cloned().flatten().unwrap_or_default();
        let xsep = self.cfg.gets("xdatasep").to_string();
        let r2 = PerlRegex::new(&format!(r"^([^{0}]+){0}([^{0}]+)(?:{0}(\d+))?$", xsep));
        let caps = r2.ok().and_then(|r| r.captures(&xref));
        let (xe, xf, xfp) = match caps {
            Some(c) => (c.get(1).cloned().flatten(), c.get(2).cloned().flatten(), c.get(3).cloned().flatten()),
            None => (None, None, None),
        };
        let Some(xf) = xf else {
            let k = be.citekey().to_string();
            let t = be.entrytype().to_string();
            let s = self.cur_secnum();
            self.warn(&format!("{} entry '{}' has XDATA reference from field '{}' that contains no source field (section {})", t, k, reffield, s), Some(be));
            return false;
        };
        be.xdatarefs.push(XDataRef {
            reffield: reffield.to_string(),
            refposition: pos.map(|p| p + 1).unwrap_or(1),
            xdataentries: vec![xe.unwrap_or_default()],
            xdatafield: Some(xf),
            // Before 2.17 a reference without a position means position 1.
            xdataposition: xfp.unwrap_or_else(|| if self.version.behaviour().xdata_splice_all { "*" } else { "1" }.into()),
            resolved: false,
        });
        true
    }

    fn handle_annotation(&mut self, _be: &mut Entry, fcf: &str, value: &str, key: &str, ann: &str, nam: &str) {
        let mut field = fcf.to_string();
        let mut name = "default".to_string();
        if let Some(p) = find_named_annotation(&field, ann, nam) {
            name = field[p + ann.len() + nam.len()..].to_string();
            field.truncate(p + ann.len());
        }
        if field.ends_with(ann) {
            field.truncate(field.len() - ann.len());
        }
        static R: std::sync::OnceLock<fancy_regex::Regex> = std::sync::OnceLock::new();
        let items = R.get_or_init(|| fancy_regex::Regex::new(r#"((?:[^;"]|"[^"]*")+)"#).expect("static"));
        static R2: std::sync::OnceLock<fancy_regex::Regex> = std::sync::OnceLock::new();
        let parts = R2.get_or_init(|| fancy_regex::Regex::new(r"^\s*(\d+)?:?([^=]+)?=(.+)").expect("static"));
        static R3: std::sync::OnceLock<fancy_regex::Regex> = std::sync::OnceLock::new();
        let lit = R3.get_or_init(|| fancy_regex::Regex::new(r#"(?s)^\s*"(.+)"\s*$"#).expect("static"));
        let found: Vec<String> = items.find_iter(value).filter_map(|m| m.ok()).map(|m| m.as_str().to_string()).collect();
        for a in found {
            let a = utils::perl_trim(&a).to_string();
            if a.is_empty() {
                continue;
            }
            let c = parts.captures(&a).ok().flatten();
            let Some(c) = c.filter(|c| c.get(3).is_some()) else {
                self.warn(&format!("Invalid annotation '{}' in field '{}' of entry '{}', ignoring", a, fcf, key), None);
                continue;
            };
            let count = c.get(1).map(|m| m.as_str().to_string());
            let part = c.get(2).map(|m| m.as_str().to_string());
            let mut annv = c.get(3).map(|m| m.as_str().to_string()).unwrap_or_default();
            let mut literal = "0";
            if let Ok(Some(l)) = lit.captures(&annv) {
                literal = "1";
                annv = l.get(1).map(|m| m.as_str().to_string()).unwrap_or_default();
            }
            let count_v = count.clone().filter(|c| !c.is_empty() && c != "0");
            let slot = match (&part, &count_v) {
                (Some(p), _) if !p.is_empty() && p != "0" => ("part", count.clone().unwrap_or_default(), p.clone()),
                (_, Some(c)) => ("item", c.clone(), String::new()),
                _ => ("field", String::new(), String::new()),
            };
            self.annotations
                .entry(slot.0.to_string())
                .or_default()
                .entry(key.to_string())
                .or_default()
                .entry(field.clone())
                .or_default()
                .entry(name.clone())
                .or_default()
                .entry(slot.1)
                .or_default()
                .insert(slot.2, (annv, literal.to_string()));
        }
    }

    fn handle_literal(&mut self, be: &mut Entry, field: &str, value: &str, key: &str) -> HandlerOut {
        let fcf = fc(field);
        if self.add_xdata_ref(be, field, value, None) {
            return HandlerOut::Value(Value::Str(value.to_string()));
        }
        let truthy = |v: &str| !v.is_empty() && v != "0";
        if fcf == "year" {
            if be.get_datafield("year").is_some_and(Value::truthy) {
                return HandlerOut::None;
            }
            if truthy(value) && !ucd_num_defined(value) {
                self.warn(&format!("legacy year field '{}' in entry '{}' is not an integer - this will probably not sort properly.", value, key), None);
            }
        }
        if fcf == "month" {
            if be.get_datafield("month").is_some_and(Value::truthy) {
                return HandlerOut::None;
            }
            let mv = if self.version.behaviour().warn_month_names { value.to_string() } else { hack_month(value) };
            if truthy(value) && !ucd_num_defined(&mv) {
                self.warn(&format!("legacy month field '{}' in entry '{}' is not an integer - this will probably not sort properly.", value, key), None);
            }
        }
        if fcf == "isbn" {
            return HandlerOut::Value(Value::Str(self.isbn_options(value, key)));
        }
        if fcf == "month" {
            HandlerOut::Value(Value::Str(hack_month(value)))
        } else if fcf == "langid" {
            let m = crate::locales::LOCALE_MAP_R.iter().find(|(k, _)| *k == value).map(|(_, v)| v.to_string());
            HandlerOut::Value(Value::Str(m.unwrap_or_else(|| value.to_string())))
        } else {
            HandlerOut::Value(Value::Str(value.to_string()))
        }
    }

    /// The ISBN options of `_literal` (`isbn10`, `isbn13`, `isbn_normalise`):
    /// returns the value to store; warns about an invalid ISBN and returns it
    /// unchanged.
    /// `remove_outer` as the release being followed has it.
    fn remove_outer(&self, s: &str) -> (bool, String) {
        if self.version.behaviour().remove_outer_balanced { utils::remove_outer(s) } else { utils::remove_outer_legacy(s) }
    }

    pub fn isbn_options(&mut self, value: &str, key: &str) -> String {
        let Some(mut isbn) = crate::isbn::Isbn::new(value).filter(|i| i.is_valid()) else {
            self.warn(&format!("ISBN '{}' in entry '{}' is invalid - run biber with '--validate_datamodel' for details.", value, key), None);
            return value.to_string();
        };
        let mut v = value.to_string();
        if self.cfg.flag("isbn13") {
            if let Some(i) = isbn.as_isbn13() {
                isbn = i;
                v = isbn.isbn().to_string();
            }
        } else if self.cfg.flag("isbn10") {
            match isbn.as_isbn10() {
                Some(i) => {
                    isbn = i;
                    v = isbn.isbn().to_string();
                }
                None => self.warn(&format!("ISBN '{}' in entry '{}' has no ISBN-10 form - leaving it as ISBN-13", v, key), None),
            }
        }
        if self.cfg.flag("isbn_normalise") {
            v = isbn.as_string().unwrap_or_default();
        }
        v
    }

    fn handle_range(&mut self, be: &mut Entry, field: &str, value: &str, key: &str) -> HandlerOut {
        if self.add_xdata_ref(be, field, value, None) {
            return HandlerOut::Value(Value::Str(value.to_string()));
        }
        static SPLIT: std::sync::OnceLock<fancy_regex::Regex> = std::sync::OnceLock::new();
        let split = SPLIT.get_or_init(|| fancy_regex::Regex::new(r"\s*[;,]\s*").expect("static"));
        static RES: std::sync::OnceLock<Vec<fancy_regex::Regex>> = std::sync::OnceLock::new();
        let res = RES.get_or_init(|| {
            [
                r"(?s)\A\s*(\{[^\}]+\}|\P{Pd}+?)\s*\z",
                r"(?s)\A\s*(\{[^\}]+\}|[^\p{Pd} ]+)\s*(\p{Pd}+)\s*(\{[^\}]+\}|\P{Pd}*?)\s*\z",
                r"(?s)\A\s*(.+)(\p{Pd}{2,})(.+?)\s*\z",
                r"(?s)\A\s*(.+)(\p{Pd}+)(.+?)\s*\z",
            ]
            .iter()
            .map(|p| fancy_regex::Regex::new(p).expect("static"))
            .collect()
        });
        static RES_LEGACY: std::sync::OnceLock<Vec<fancy_regex::Regex>> = std::sync::OnceLock::new();
        let res = if self.version.behaviour().legacy_ranges {
            RES_LEGACY.get_or_init(|| {
                [
                    r"(?s)\A\s*(\P{Pd}+)\s*\z",
                    r"(?s)\A\s*(\{[^\}]+\}|[^\p{Pd} ]+)\s*(\p{Pd}+)\s*(\{[^\}]+\}|\P{Pd}*)\s*\z",
                    r"(?s)\A\s*(.+)(\p{Pd}{2,})(.+)\s*\z",
                    r"(?s)\A\s*(.+)(\p{Pd}+)(.+)\s*\z",
                ]
                .iter()
                .map(|p| fancy_regex::Regex::new(p).expect("static"))
                .collect()
            })
        } else {
            res
        };
        let mut parts: Vec<String> = Vec::new();
        let mut last = 0;
        for m in split.find_iter(value).flatten() {
            parts.push(value[last..m.start()].to_string());
            last = m.end();
        }
        parts.push(value[last..].to_string());
        while parts.last().is_some_and(String::is_empty) {
            parts.pop();
        }
        let mut out = Vec::new();
        for ov in parts {
            let v = ov.replace('~', " ");
            let mut start: Option<String> = None;
            let mut end: Option<String> = None;
            for r in res {
                if let Ok(Some(c)) = r.captures(&v) {
                    start = c.get(1).map(|m| m.as_str().to_string());
                    if c.get(2).is_some_and(|m| !m.as_str().is_empty() && m.as_str() != "0") {
                        end = Some(c.get(3).map(|m| m.as_str().to_string()).unwrap_or_default());
                    }
                    break;
                }
            }
            let unbrace = |s: &str| -> String {
                if s.len() >= 2 && s.starts_with('{') && s.ends_with('}') && !s[1..s.len() - 1].contains('}') && s.len() > 2 {
                    s[1..s.len() - 1].to_string()
                } else {
                    s.to_string()
                }
            };
            let start = start.map(|s| unbrace(&s));
            let end = end.map(|e| if !e.is_empty() && e != "0" { unbrace(&e) } else { e });
            match start {
                Some(s) if !s.is_empty() && s != "0" => out.push((s, end)),
                _ => {
                    self.warn(&format!("Range field '{}' in entry '{}' is malformed, falling back to literal", field, key), Some(be));
                    out.push((ov.clone(), None));
                }
            }
        }
        HandlerOut::Value(Value::Range(out))
    }

    fn handle_name(&mut self, be: &mut Entry, e: &BtEntry, field: &str, value: &str, key: &str) -> Result<HandlerOut, Fatal> {
        let fcf = fc(field);
        let xnamesep = self.cfg.gets("xnamesep").to_string();
        let mut names = Names { id: self.new_id(), ntype: fcf.clone(), ..Default::default() };
        let mut errs = btparse::Errors::default();
        let filename = self.cur_datasource.clone();
        let line = e.field_line(field);
        let namesep = self.cfg.gets("namesep").to_string();
        let tmp = if self.version.behaviour().text_bibtex_0x {
            btparse::split_list(&mut errs, &nfc(value), &namesep, None, 0, "substring")
        } else {
            btparse::split_list(&mut errs, &nfc(value), &namesep, Some(&filename), line, "name")
        };
        self.report_bt_errors(errs);
        let nlopt_re = PerlRegex::new(&format!(r"^(\S+)\s*{}\s*(\S+)?$", xnamesep)).ok();
        let nps = self.dm.get_constant_value("nameparts");
        let xname_re = PerlRegex::new(&format!(r"(?:{})\s*{}", nps.join("|"), xnamesep)).ok();
        for (i, n) in tmp.iter().enumerate() {
            let name = n.as_deref().map(nfd).unwrap_or_default();
            if self.add_xdata_ref(be, field, &name, Some(i)) {
                let id = self.new_id();
                names.add_name(Name { id, xdata: Some(name.clone()), ..Default::default() });
                continue;
            }
            if let Some(c) = nlopt_re.as_ref().and_then(|r| r.captures(&name)) {
                let nlo = lc(c.get(1).cloned().flatten().as_deref().unwrap_or(""));
                let nlov = c.get(2).cloned().flatten().unwrap_or_else(|| "1".into());
                if let Some(so) = self.cfg.scopes.scopeopt.get("NAMELIST").and_then(|m| m.get(&nlo)).cloned() {
                    for (o, v) in self.expand_option_input(&nlo, &nlov, so.backendin.as_deref()) {
                        names.options.insert(o, v);
                    }
                    continue;
                }
            }
            if name.is_empty() || name == "0" {
                self.warn(&format!("Name in key '{}' is empty (probably consecutive 'and'): skipping entry '{}'", key, key), Some(be));
                self.section_mut().del_citekey(key);
                return Ok(HandlerOut::Skip);
            }
            let no = if xname_re.as_ref().is_some_and(|r| r.is_match(&name)) && !self.cfg.flag("noxname") {
                match self.parsename_x(&name, &fcf, key) {
                    Some(n) => n,
                    None => continue,
                }
            } else if self.version.behaviour().legacy_name_checks {
                let escaped = name.len() > 2 && name.starts_with('{') && name.ends_with('}');
                if !escaped {
                    if name.matches(',').count() > 2 {
                        self.error_nodie(&format!("Name \"{}\" has too many commas, skipping entry '{}'", name, key));
                        self.section_mut().del_citekey(key);
                        return Ok(HandlerOut::Skip);
                    }
                    if name.contains(",,") {
                        self.error_nodie(&format!("Name \"{}\" is malformed (consecutive commas): skipping entry '{}'", name, key));
                        self.section_mut().del_citekey(key);
                        return Ok(HandlerOut::Skip);
                    }
                }
                self.parsename(&name, &fcf, None)
            } else {
                let toplevel = strip_brace_groups(&name);
                let commas = toplevel.matches(',').count();
                if commas > 2 {
                    self.error_nodie(&format!("Name \"{}\" has too many commas, skipping entry '{}'", name, key));
                    self.section_mut().del_citekey(key);
                    return Ok(HandlerOut::Skip);
                }
                static CC: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
                if CC.get_or_init(|| regex::Regex::new(r",\s*,").expect("static")).is_match(&toplevel) {
                    self.warn(&format!("Name \"{}\" in key '{}' has consecutive commas: skipping entry '{}'", name, key, key), Some(be));
                    self.section_mut().del_citekey(key);
                    return Ok(HandlerOut::Skip);
                }
                let no = self.parsename(&name, &fcf, Some((&filename, line, i as i64 + 1)));
                if no.namepart("family").is_empty() {
                    self.warn(&format!("Name \"{}\" in key '{}' has no family part: skipping entry '{}'", name, key, key), Some(be));
                    self.section_mut().del_citekey(key);
                    return Ok(HandlerOut::Skip);
                }
                no
            };
            if lc(&no.rawstring) == self.cfg.gets("others_string") {
                names.morenames = true;
            } else {
                names.add_name(no);
            }
        }
        Ok(if names.count() > 0 { HandlerOut::Value(Value::Names(names)) } else { HandlerOut::None })
    }

    /// `parsename`.
    pub fn parsename(&mut self, namestr: &str, _field: &str, loc: Option<(&str, i64, i64)>) -> Name {
        let mut s = namestr.trim_matches(is_space).to_string();
        static WS: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        s = WS.get_or_init(|| regex::Regex::new(r"\s+|\\\s").expect("static")).replace_all(&s, " ").into_owned();
        static ENV: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        s = ENV.get_or_init(|| regex::Regex::new(r"(?s)\A\{\{+([^\{\}]+)\}+\}\z").expect("static")).replace(&s, "{$1}").into_owned();
        if self.cfg.flag("fixinits") {
            static FI: std::sync::OnceLock<fancy_regex::Regex> = std::sync::OnceLock::new();
            s = FI.get_or_init(|| fancy_regex::Regex::new(r"(\w)\.(\w)").expect("static")).replace_all(&s, "$1. $2").into_owned();
        }
        let mut errs = btparse::Errors::default();
        let (f, l, n) = if self.version.behaviour().text_bibtex_0x { ("", 0, 0) } else { loc.unwrap_or(("", 0, 0)) };
        let sn = btparse::split_name(&mut errs, &nfc(&s), if f.is_empty() { None } else { Some(f) }, l, n);
        self.report_bt_errors(errs);
        let fmt = |p| nfd(&btparse::format_name_part(&sn, p));
        let mut namec: Vec<(&str, String)> = vec![
            ("prefix", fmt(btparse::NamePart::Von)),
            ("family", fmt(btparse::NamePart::Last)),
            ("given", fmt(btparse::NamePart::First)),
            ("suffix", fmt(btparse::NamePart::Jr)),
        ];
        let mut name = Name { id: self.new_id(), ..Default::default() };
        let noinit: Vec<PerlRegex> = self.cfg.noinit_re.iter().map(|r| (**r).clone()).collect();
        for (np, v) in namec.iter_mut() {
            let truthy = !v.is_empty() && v != "0";
            if truthy {
                let (stripped, sv) = self.remove_outer(v);
                let mut part = v.clone();
                if stripped {
                    static S: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
                    part = S.get_or_init(|| regex::Regex::new(r"\s+").expect("static")).replace_all(v, "_").into_owned();
                }
                let part = utils::strip_noinit(&part, &noinit);
                let inits = utils::gen_initials(&split_initials_source(&part));
                self.section_mut().set_np_length(np, sv.chars().count());
                self.section_mut().set_np_length(&format!("{}-i", np), inits.join("").chars().count());
                name.parts.insert(np.to_string(), NamePart { string: Some(sv), initial: Some(inits) });
                name.strip.insert(np.to_string(), stripped);
            } else {
                name.parts.insert(np.to_string(), NamePart { string: None, initial: None });
                name.strip.insert(np.to_string(), false);
            }
        }
        name.rawstring = ["prefix", "family", "given", "suffix"].iter().map(|p| name.namepart(p).to_string()).collect::<Vec<_>>().join("");
        name
    }

    /// `parsename_x`: a name in the extended format
    /// (`family=Smith, given=John, useprefix=true`): name parts, `-i`
    /// initials, `id` (hash id) and per-name options. Unknown keys warn and
    /// are ignored.
    fn parsename_x(&mut self, namestr: &str, field: &str, key: &str) -> Option<Name> {
        let xnamesep = self.cfg.gets("xnamesep").to_string();
        let nps = self.dm.get_constant_value("nameparts");
        let mut namec: BTreeMap<String, String> = BTreeMap::new();
        let mut inits: BTreeMap<String, Vec<String>> = BTreeMap::new();
        let mut hashid: Option<String> = None;
        let mut opts: BTreeMap<String, String> = BTreeMap::new();
        for np in split_csv(namestr) {
            let split = if self.version.behaviour().xname_split_last { split_xname_part_last } else { split_xname_part };
            // a part without the separator: Perl's $npn is undef there, '' after lc
            let (npn, npv) = split(&np, &xnamesep).unwrap_or_default();
            let npn = lc(&npn);
            if let Some(so) = self.cfg.scopes.scopeopt.get("NAME").and_then(|m| m.get(&npn)).cloned() {
                for (o, v) in self.expand_option_input(&npn, &npv, so.backendin.as_deref()) {
                    opts.insert(o, v);
                }
                continue;
            }
            let base = npn.strip_suffix("-i").unwrap_or(&npn);
            let hashids = self.version.behaviour().namehash_templates;
            if !nps.iter().any(|p| p == base) && !(hashids && npn == "id") {
                let what = if hashids { "namepart option" } else { "namepart" };
                self.warn(&format!("Invalid {} '{}' found in extended name format name '{}' in entry '{}', ignoring", what, npn, field, key), None);
                continue;
            }
            if let Some(b) = npn.strip_suffix("-i") {
                inits.insert(b.to_string(), split_initials_x(&npv));
            } else if npn == "id" {
                hashid = Some(npv);
            } else if utils::has_outer(&npv) {
                namec.insert(npn, npv);
            } else {
                let parts: Vec<String> = npv.split_whitespace().map(str::to_string).collect();
                namec.insert(npn, utils::join_name_parts(&parts));
            }
        }
        let mut name = Name { id: self.new_id(), ..Default::default() };
        for np in &nps {
            match namec.get(np) {
                Some(v) => {
                    let (stripped, sv) = self.remove_outer(v);
                    let mut part = sv.clone();
                    if stripped {
                        part = sv.split_whitespace().collect::<Vec<_>>().join("_");
                    }
                    let part = utils::strip_noinit(&part, &self.cfg.noinit_re.iter().map(|r| (**r).clone()).collect::<Vec<_>>());
                    let ini = inits.get(np).cloned().unwrap_or_else(|| {
                        let src: Vec<String> = part.split(|c: char| c.is_whitespace() || c == '~').filter(|x| !x.is_empty()).map(str::to_string).collect();
                        utils::gen_initials(&src)
                    });
                    if !sv.is_empty() && sv != "0" {
                        self.section_mut().set_np_length(np, sv.chars().count());
                    }
                    self.section_mut().set_np_length(&format!("{}-i", np), ini.join("").chars().count());
                    name.parts.insert(np.clone(), NamePart { string: Some(sv), initial: Some(ini) });
                    name.strip.insert(np.clone(), stripped && self.version.behaviour().xname_records_stripped);
                }
                None => {
                    name.parts.insert(np.clone(), NamePart { string: None, initial: None });
                }
            }
        }
        name.hashid = hashid;
        name.options = opts;
        name.rawstring = nps.iter().map(|p| name.namepart(p).to_string()).collect::<Vec<_>>().join("");
        Some(name)
    }

    fn handle_datetime(&mut self, be: &mut Entry, e: &BtEntry, field: &str, key: &str, ds: &str) {
        let datetype = field.strip_suffix("date").unwrap_or(field).to_string();
        let date = e.get(field).unwrap_or("").to_string();
        let bee = be.entrytype().to_string();
        let julian = if self.cfg.blx_flag(None, "julian", None, None) {
            let gs = self.cfg.blx_str(None, "gregorianstart", None, None);
            let p: Vec<&str> = gs.split(|c: char| crate::utils::is_dash(c)).collect();
            match (p.first().and_then(|y| y.parse().ok()), p.get(1).and_then(|m| m.parse().ok()), p.get(2).and_then(|d| d.parse().ok())) {
                (Some(y), Some(m), Some(d)) => Some((y, m, d)),
                _ => Some((1582, 10, 15)),
            }
        } else {
            None
        };
        let seasons = self.version.behaviour().season_dateparts;
        let ydf = if seasons { "season" } else { "yeardivision" };
        let r = crate::dates::parse_date_range(&date, julian, seasons);
        let set = |be: &mut Entry, k: String, v: &str| be.set_field(&k, Value::Str(v.to_string()));
        if r.dateunknown {
            set(be, format!("{}dateunknown", datetype), "1");
        }
        if r.enddateunknown {
            set(be, format!("{}enddateunknown", datetype), "1");
        }
        if let Some(u) = &r.unspec {
            set(be, format!("{}dateunspecified", datetype), u);
        }
        match &r.start {
            Some(Some(sd)) => {
                set(be, format!("{}datesplit", datetype), "1");
                if !sd.missing_year && sd.year != 0 && datetype.is_empty() {
                    if let Some(y) = e.get("year").filter(|v| !v.is_empty() && *v != "0") {
                        if utils::perl_num(&sd.year.to_string()) != utils::perl_num(y) {
                            self.warn(&format!("Overwriting field 'year' with year value from field 'date' for entry '{}'", key), Some(be));
                        }
                    }
                }
                if !sd.missing_month && datetype.is_empty() {
                    if let Some(m) = e.get("month").filter(|v| !v.is_empty() && *v != "0") {
                        if utils::perl_num(&sd.month.to_string()) != utils::perl_num(m) {
                            self.warn(&format!("Overwriting field 'month' with month value from field 'date' for entry '{}'", key), Some(be));
                        }
                    }
                }
                if sd.julian {
                    set(be, format!("{}datejulian", datetype), "1");
                }
                if r.end.as_ref().and_then(|x| x.as_ref()).is_some_and(|d| d.julian) {
                    set(be, format!("{}enddatejulian", datetype), "1");
                }
                if sd.approximate {
                    set(be, format!("{}dateapproximate", datetype), "1");
                }
                if r.end_approximate {
                    set(be, format!("{}enddateapproximate", datetype), "1");
                }
                if sd.uncertain {
                    set(be, format!("{}dateuncertain", datetype), "1");
                }
                if r.end_uncertain {
                    set(be, format!("{}enddateuncertain", datetype), "1");
                }
                if let Some(yd) = &sd.yeardivision {
                    set(be, format!("{}{}", datetype, ydf), yd);
                }
                self.set_date_parts(be, &datetype, "", sd);
            }
            Some(None) => {
                be.set_datafield(&format!("{}year", datetype), Value::Str(String::new()));
            }
            None => {
                self.warn(&format!("{} entry '{}' ({}): Invalid format '{}' of date field '{}' - ignoring", bee, key, ds, date, field), Some(be));
                return;
            }
        }
        if r.sep {
            match &r.end {
                Some(Some(ed)) => {
                    set(be, format!("{}datesplit", datetype), "1");
                    self.set_date_parts(be, &datetype, "end", ed);
                    if let Some(yd) = &ed.yeardivision {
                        set(be, format!("{}end{}", datetype, ydf), yd);
                    }
                }
                Some(None) => {
                    be.set_datafield(&format!("{}endyear", datetype), Value::Str(String::new()));
                }
                None => {
                    self.warn(&format!("{} entry '{}' ({}): Invalid format '{}' of end date field '{}' - ignoring", bee, key, ds, date, field), Some(be));
                }
            }
        }
    }

    fn set_date_parts(&mut self, be: &mut Entry, dt: &str, end: &str, d: &crate::dates::ParsedDate) {
        let sd = |be: &mut Entry, part: &str, v: String| be.set_datafield(&format!("{}{}{}", dt, end, part), Value::Str(v));
        if !d.missing_year {
            sd(be, "year", d.resolve(&d.year.to_string()));
            be.set_field(&format!("{}{}era", dt, end), Value::Str(d.era().into()));
        }
        if !d.missing_month {
            sd(be, "month", d.resolve(&d.month.to_string()));
        }
        if !d.missing_day {
            sd(be, "day", d.resolve(&d.day.to_string()));
        }
        if !d.missing_time {
            sd(be, "hour", d.resolve(&d.hour.to_string()));
            sd(be, "minute", d.resolve(&d.minute.to_string()));
            sd(be, "second", d.resolve(&d.second.to_string()));
            if let Some(tz) = &d.timezone {
                sd(be, "timezone", utils::tzformat(tz));
            }
        }
    }
}

/// Field handler outcome.
enum HandlerOut {
    Skip,
    Value(Value),
    None,
}

/// Source map step outcome.
enum StepResult {
    Continue,
    NextStep,
    NextMap,
}

/// Unicode::UCD::num approximation: the value of a string of digits from
/// one script, as ASCII digits (non-digit strings unchanged).
/// Whether `Unicode::UCD::num($s)` is defined, i.e. `looks_like_number(num($s))`:
/// one character with a numeric value, or a run of decimal digits of one
/// script block (`"-500"`, `"2004a"`, `" 2004"` are not numbers there).
pub fn ucd_num_defined(s: &str) -> bool {
    let mut cs = s.chars();
    let Some(first) = cs.next() else { return false };
    if cs.as_str().is_empty() {
        return first.is_numeric();
    }
    let Some(d0) = unicode_digit_value(first) else { return false };
    let zero = first as u32 - d0;
    s.chars().all(|c| unicode_digit_value(c).is_some_and(|d| c as u32 - d == zero))
}

/// `Unicode::UCD::num`-like normalisation used by the datamodel checks: a
/// run of non-ASCII decimal digits becomes ASCII digits; anything else is
/// returned unchanged.
pub fn unicode_num(s: &str) -> String {
    if !s.is_empty() && s.chars().all(|c| c.is_numeric()) && !s.chars().all(|c| c.is_ascii_digit()) {
        let mut out = String::new();
        for c in s.chars() {
            match c.to_digit(10).or_else(|| unicode_digit_value(c)) {
                Some(d) => out.push(char::from_digit(d, 10).unwrap_or('0')),
                None => return s.to_string(),
            }
        }
        return out;
    }
    s.to_string()
}

fn unicode_digit_value(c: char) -> Option<u32> {
    crate::unicode::digit_value(c)
}

fn is_annotation_field(f: &str, ann: &str, nam: &str) -> bool {
    // $field =~ m/$ann(?:$nam.+)?$/ with literal markers
    if f.ends_with(ann) {
        return true;
    }
    find_named_annotation(f, ann, nam).is_some()
}

fn find_named_annotation(f: &str, ann: &str, nam: &str) -> Option<usize> {
    let pat = format!("{}{}", ann, nam);
    let mut start = 0;
    while let Some(p) = f[start..].find(&pat) {
        let at = start + p;
        if at > 0 && at + pat.len() < f.len() {
            return Some(at);
        }
        start = at + 1;
        if start >= f.len() {
            break;
        }
    }
    None
}

/// `(\{(?:[^{}]++|(?1))*\})` replaced by `{}`: remove balanced brace groups.
fn strip_brace_groups(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let b: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < b.len() {
        if b[i] == '{' {
            let mut depth = 0;
            let mut j = i;
            let mut closed = None;
            while j < b.len() {
                if b[j] == '{' {
                    depth += 1;
                } else if b[j] == '}' {
                    depth -= 1;
                    if depth == 0 {
                        closed = Some(j);
                        break;
                    }
                }
                j += 1;
            }
            if let Some(j) = closed {
                out.push_str("{}");
                i = j + 1;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    out
}

/// `split(/[\h~]+(?![^{]*\})/, $part)`: split on blanks and ties that are
/// not inside a brace group.
fn split_initials_source(part: &str) -> Vec<String> {
    let chars: Vec<char> = part.chars().collect();
    let is_h = |c: char| c == '~' || c == '\t' || c == ' ' || c == '\u{a0}' || c == '\u{1680}' || c == '\u{180e}' || ('\u{2000}'..='\u{200a}').contains(&c) || c == '\u{202f}' || c == '\u{205f}' || c == '\u{3000}';
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut i = 0;
    while i < chars.len() {
        if is_h(chars[i]) {
            let mut j = i;
            while j < chars.len() && is_h(chars[j]) {
                j += 1;
            }
            // lookahead (?![^{]*\}) after the run
            let mut k = j;
            let mut inside = false;
            while k < chars.len() && chars[k] != '{' {
                if chars[k] == '}' {
                    inside = true;
                    break;
                }
                k += 1;
            }
            if !inside {
                out.push(std::mem::take(&mut cur));
                i = j;
                continue;
            }
            // Perl backtracks to shorter runs; a shorter run is followed by
            // a blank, so the lookahead result is the same.
            for c in &chars[i..j] {
                cur.push(*c);
            }
            i = j;
            continue;
        }
        cur.push(chars[i]);
        i += 1;
    }
    out.push(cur);
    while out.last().is_some_and(String::is_empty) {
        out.pop();
    }
    out
}

/// `maploopreplace`.
/// The `$MAPLOOP` value of a source map loop iteration. `Legacy` (before
/// 2.24): nothing is replaced unless the value is true.
#[derive(Clone, Copy)]
pub(crate) enum MapLoop<'a> {
    Value(Option<&'a str>),
    Legacy(Option<&'a str>),
}

pub(crate) fn maploopreplace(s: &str, ml: MapLoop, uniqval: &mut Option<String>, count: &mut u64) -> String {
    let ml = match ml {
        MapLoop::Value(m) => m,
        MapLoop::Legacy(None) => return s.to_string(),
        MapLoop::Legacy(m) => m,
    };
    let mut s = s.to_string();
    if let Some(m) = ml {
        s = s.replace("$MAPLOOP", m);
    }
    s = s.replace("$MAPUNIQVAL", uniqval.as_deref().unwrap_or(""));
    if s.contains("$MAPUNIQ") {
        *count += 1;
        let u = format!("mapuniq{}", count);
        s = s.replace("$MAPUNIQ", &u);
        *uniqval = Some(u);
    }
    s
}

/// `s/(?<!\\)\$(\d)/$imatches[$1] // ''/ge` (with `quotemeta` when `qm`;
/// `\d+` then).
pub(crate) fn subst_captures(s: &str, imatches: &[Option<String>], qm: bool) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '$' && (i == 0 || chars[i - 1] != '\\') && i + 1 < chars.len() && chars[i + 1].is_ascii_digit() {
            let mut j = i + 1;
            let mut n = String::new();
            while j < chars.len() && chars[j].is_ascii_digit() && (qm || n.is_empty()) {
                n.push(chars[j]);
                j += 1;
            }
            let idx: usize = n.parse().unwrap_or(0);
            let v = imatches.get(idx).cloned().flatten().unwrap_or_default();
            out.push_str(&if qm { quotemeta(&v) } else { v });
            i = j;
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

/// `imatch`: (neg)match; returns ($&, captures...) or empty. The pattern is
/// compiled as biber's `qr//` (only /i), whose flags the outer `/xms` cannot change.
pub(crate) fn imatch(value: &str, re: &str, neg: bool, ci: bool) -> Vec<Option<String>> {
    if re.is_empty() {
        return Vec::new();
    }
    let Ok(r) = PerlRegex::with_flags(re, ci) else { return Vec::new() };
    let caps = r.captures(value);
    if neg {
        if caps.is_none() { vec![Some(String::new())] } else { Vec::new() }
    } else {
        caps.unwrap_or_default()
    }
}

/// `ireplace`: global replace with a Perl double-quoted replacement.
pub(crate) fn ireplace(b: &mut Biber, value: &str, m: &str, r: &str, ci: bool) -> String {
    if m.is_empty() {
        return value.to_string();
    }
    let Ok(re) = PerlRegex::with_flags(m, ci) else {
        return value.to_string();
    };
    let mut warns: Vec<String> = Vec::new();
    let out = re.replace_all_with_match(value, |m| match crate::regex::interpolate_perl_dq(r, m) {
        Ok(v) => v,
        Err(e) => {
            let orig = m.groups[0].map(|(a, z)| &m.subject[a..z]).unwrap_or("");
            warns.push(format!("Cannot use sourcemap replacement '{}' for '{}', leaving it unchanged: {}", r, orig, e));
            orig.to_string()
        }
    });
    for w in warns {
        b.warn(&w, None);
    }
    out
}

/// Annotation store: scope -> key -> field -> name -> count -> part -> (value, literal).
pub type Annotations = BTreeMap<String, BTreeMap<String, BTreeMap<String, BTreeMap<String, BTreeMap<String, BTreeMap<String, (String, String)>>>>>>;

#[allow(dead_code)]
fn unused(_: ErrClass) {}

/// `split(/\R/, $s, -1)` on a character string: `\R` is CR LF or one of
/// LF, VT, FF, CR, NEL (U+0085), LS (U+2028), PS (U+2029).
pub fn split_lines_r(s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut it = s.char_indices().peekable();
    while let Some((i, c)) = it.next() {
        let len = match c {
            '\r' if it.peek().is_some_and(|(_, n)| *n == '\n') => {
                it.next();
                2
            }
            '\n' | '\u{0B}' | '\u{0C}' | '\r' | '\u{85}' | '\u{2028}' | '\u{2029}' => c.len_utf8(),
            _ => continue,
        };
        out.push(&s[start..i]);
        start = i + len;
    }
    out.push(&s[start..]);
    out
}

/// Text::CSV (`allow_whitespace`) fields of a comma-separated line:
/// whitespace around fields is dropped and `"..."` fields are unquoted
/// (`""` is a quote).
pub fn split_csv(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut inq = false;
    let mut quoted = false;
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if inq {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    cur.push('"');
                    chars.next();
                } else {
                    inq = false;
                }
            } else {
                cur.push(c);
            }
        } else if c == '"' && cur.trim().is_empty() {
            cur.clear();
            inq = true;
            quoted = true;
        } else if c == ',' {
            out.push(if quoted { std::mem::take(&mut cur) } else { std::mem::take(&mut cur).trim_matches(|c: char| c == ' ' || c == '\t').to_string() });
            quoted = false;
        } else {
            cur.push(c);
        }
    }
    out.push(if quoted { cur } else { cur.trim_matches(|c: char| c == ' ' || c == '\t').to_string() });
    out
}

/// `m/^\s*(.+?)\s*\Q$xnamesep\E\s*(.+?)\s*$/`: a name part and its value.
fn split_xname_part(np: &str, sep: &str) -> Option<(String, String)> {
    let t = np.trim_matches(is_space);
    let first = t.chars().next()?.len_utf8();
    let p = t[first..].find(sep)? + first;
    let (a, b) = (t[..p].trim_end_matches(is_space), t[p + sep.len()..].trim_start_matches(is_space));
    if a.is_empty() || b.is_empty() {
        return None;
    }
    Some((a.to_string(), b.to_string()))
}

/// The split of `m/^(.+)\s*$xnamesep\s*(.+)$/x` (before biber 2.24): at
/// the last separator, the name keeping any spaces before it.
fn split_xname_part_last(np: &str, sep: &str) -> Option<(String, String)> {
    let t = np.trim_matches(is_space);
    let first = t.chars().next()?.len_utf8();
    let p = t[first..].rfind(sep)? + first;
    let b = t[p + sep.len()..].trim_start_matches(is_space);
    if b.is_empty() {
        return None;
    }
    Some((t[..p].to_string(), b.to_string()))
}

/// `_split_initials`: grapheme clusters, with `{...}` groups kept whole.
fn split_initials_x(npv: &str) -> Vec<String> {
    use unicode_segmentation::UnicodeSegmentation;
    let mut out = Vec::new();
    let mut ci = false;
    let mut acc = String::new();
    for c in npv.graphemes(true) {
        if c == "{" {
            ci = true;
        } else if c == "}" {
            ci = false;
            out.push(std::mem::take(&mut acc));
        } else if ci {
            acc.push_str(c);
        } else {
            out.push(c.to_string());
        }
    }
    out
}
