//! Tool mode (`biber --tool <datasource>`: `tool_mode_setup`,
//! `process_setup_tool`, `prepare_tool`) and the pseudo-section that
//! `--output-format=bibtex` adds to a normal run.

use crate::bcf::{self, DataSourceDef};
use crate::biber::{Biber, Fatal};
use crate::config::BlxVal;
use crate::datamodel::DataModel;
use crate::section::{DataList, Section};
use crate::unicode::lc;

/// The pseudo-section of tool mode and of bibtex output.
pub const TOOL_SECTION: &str = "99999";

impl Biber<'_> {
    /// `tool_mode_setup`: one pseudo-section with all keys of the data
    /// source `dsn`, a `tool` sorting list and tool mode's option defaults.
    pub fn tool_mode_setup(&mut self, dsn: &str) {
        normalise_encodings(self);
        let datatype = match self.cfg.get("input_format").filter(|_| self.cfg.is_cmdline("input_format")) {
            Some(f) => f.to_string(),
            None if dsn.ends_with(".bltxml") => "biblatexml".to_string(),
            None => "bibtex".to_string(),
        };
        let mut sec = Section::new(TOOL_SECTION);
        sec.datasources = Some(vec![DataSourceDef {
            section: TOOL_SECTION.into(),
            dtype: "file".into(),
            datatype,
            name: dsn.to_string(),
            encoding: Some(self.cfg.gets("input_encoding").to_string()),
            glob: None,
        }]);
        sec.allkeys = true;
        self.sections.push(sec);
        for o in ["dateapproximate", "dateera", "dateuncertain"] {
            self.cfg.set_blx(None, o, BlxVal::Str("1".into()), None);
        }
        self.cfg.set_blx(None, "namestrunchandling", BlxVal::Str("0".into()), None);
        let mut dl = DataList {
            section: TOOL_SECTION.into(),
            name: "tool/global//global/global/global".into(),
            ltype: "entry".into(),
            sortingtemplatename: "tool".into(),
            sortingnamekeytemplatename: "global".into(),
            uniquenametemplatename: "global".into(),
            labelalphanametemplatename: "global".into(),
            namehashtemplatename: "global".into(),
            ..Default::default()
        };
        self.cfg.set_blx(None, "sortlocale", BlxVal::Str("en_US".into()), None);
        let sl = self.cfg.gets("sortlocale").to_string();
        dl.sortinit_locale = if !sl.is_empty() && sl != "0" { sl } else { self.cfg.sortingtemplate.get("tool").map(|t| t.locale.clone()).unwrap_or_default() };
        self.datalists.push(dl);
        if let Some(maps) = self.cfg.sourcemap.as_mut() {
            for m in maps.iter_mut() {
                m.level = "user".into();
            }
        }
    }

    /// `process_setup_tool`: the data model from the config files, the
    /// datafield sets, and `output_safechars` for ASCII output.
    fn process_setup_tool(&mut self) -> Result<(), Fatal> {
        let ann = self.cfg.gets("annotation_marker").to_string();
        let nam = self.cfg.gets("named_annotation_marker").to_string();
        let dms = self.cfg.configfile_datamodels.clone();
        let def = dms.first().cloned().unwrap_or_default();
        match DataModel::new(&def, dms.get(1), self.cfg.flag("no_default_datamodel"), &ann, &nam) {
            Ok(dm) => self.dm = dm,
            Err(e) => self.error(&e)?,
        }
        let dfss = self.cfg.configfile_dfs.clone();
        self.resolve_datafieldsets(&dfss);
        let oe = self.cfg.gets("output_encoding").to_ascii_lowercase();
        let ie = self.cfg.gets("input_encoding").to_ascii_lowercase();
        if oe.contains("ascii") && !ie.contains("ascii") {
            self.cfg.set("output_safechars", "1");
        }
        Ok(())
    }

    /// `_resolve_datafieldsets` against the current data model.
    pub fn resolve_datafieldsets(&mut self, sets: &[(String, Vec<bcf::DfsMember>)]) {
        for (name, members) in sets {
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
    }

    /// `prepare_tool`: the pipeline of tool mode for the pseudo-section.
    pub fn prepare_tool(&mut self) -> Result<(), Fatal> {
        self.process_setup_tool()?;
        let Some(i) = self.sections.iter().position(|s| s.number == TOOL_SECTION) else { return Ok(()) };
        self.cur = i;
        self.sections[i].reset_caches();
        self.cfg.init_section_state();
        if let Err(e) = self.cfg.preprocess_options() {
            self.error(&e)?;
        }
        self.fetch_data()?;
        self.resolve_alias_refs();
        self.preprocess_sets();
        self.calculate_interentry();
        self.process_interentry()?;
        self.resolve_xdata()?;
        self.validate_datamodel()?;
        self.process_lists()?;
        Ok(())
    }

    /// The end of `parse_ctrlfile` for `--output-format=bibtex`: fake tool
    /// mode with a pseudo-section holding every section's keys and data
    /// sources, sorted by the global sorting template.
    pub fn setup_bibtex_output(&mut self) {
        if self.cfg.gets("output_format") != "bibtex" {
            return;
        }
        self.cfg.set("tool", "1");
        self.cfg.set("mincrossrefs", "1");
        self.cfg.set("minxrefs", "1");
        let mut sec = Section::new(TOOL_SECTION);
        let mut keys: Vec<String> = Vec::new();
        let mut dss: Vec<DataSourceDef> = Vec::new();
        for s in &self.sections {
            if s.allkeys {
                sec.allkeys = true;
            } else {
                keys.extend(s.get_citekeys().iter().cloned());
            }
            for ds in s.datasources.iter().flatten() {
                dss.push(ds.clone());
            }
        }
        sec.add_citekeys(&keys);
        sec.datasources = Some(dss);
        self.sections.push(sec);
        let st = self.cfg.sortingtemplatename();
        let mut dl = DataList {
            section: TOOL_SECTION.into(),
            name: format!("{}/global//global/global/global", st),
            ltype: "entry".into(),
            sortingtemplatename: st.clone(),
            sortingnamekeytemplatename: "global".into(),
            uniquenametemplatename: "global".into(),
            labelalphanametemplatename: "global".into(),
            namehashtemplatename: "global".into(),
            ..Default::default()
        };
        let sl = self.cfg.gets("sortlocale").to_string();
        dl.sortinit_locale = if !sl.is_empty() && sl != "0" { sl } else { self.cfg.sortingtemplate.get(&st).map(|t| t.locale.clone()).unwrap_or_default() };
        self.datalists.push(dl);
    }
}

/// `normalise_utf8` for the encoding options.
fn normalise_encodings(b: &mut Biber) {
    for opt in ["input_encoding", "output_encoding"] {
        let enc = b.cfg.gets(opt).to_string();
        if enc.eq_ignore_ascii_case("utf8") || enc.eq_ignore_ascii_case("utf-8") {
            b.cfg.set(opt, "UTF-8");
        }
    }
}

impl Biber<'_> {
    /// DOT output: not ported yet.
    pub fn dot_text(&mut self) -> String {
        String::new()
    }

    /// biblatexml output: not ported yet.
    pub fn biblatexml_text(&mut self) -> String {
        String::new()
    }
}
