//! Biber configuration files (`--configfile`, `biber.conf`, and in tool
//! mode `biber-tool.conf`): `Biber::Config::_config_file_set`.
//!
//! A config file is the XML of a .bcf without the `bcf:` prefix and with a
//! few elements of its own (`<noinit><option value=…/></noinit>`,
//! `<transliteration entrytype=…>`, `<collate_options>`, plain
//! `<option_name>value</option_name>` biber options). The shared elements
//! are read with `bcf::parse`.

use std::rc::Rc;

use crate::bcf::{self, Translit};
use crate::config::{BlxVal, Config, SortingTemplate};
use crate::unicode::nfd;

/// biber-tool.conf as installed with biber 2.24 (tool mode's defaults).
#[cfg(any(feature = "tool", not(target_arch = "wasm32")))]
pub const BIBER_TOOL_CONF: &str = include_str!("../data/biber-tool.conf");

/// Elements `_config_file_set` handles itself rather than as plain options.
const SPECIAL: &[&str] = &[
    "optionscope",
    "datafieldset",
    "labelalphatemplate",
    "labelalphanametemplate",
    "uniquenametemplate",
    "namehashtemplate",
    "sortingnamekeytemplate",
    "transliteration",
    "nosort",
    "noinit",
    "nolabel",
    "nolabelwidthcount",
    "collate_options",
    "sourcemap",
    "inheritance",
    "sortexclusion",
    "sortinclusion",
    "presort",
    "sortingtemplate",
    "datamodel",
];

fn kids<'a, 'i>(n: roxmltree::Node<'a, 'i>, name: &'a str) -> impl Iterator<Item = roxmltree::Node<'a, 'i>> + 'a {
    n.children().filter(move |c| c.is_element() && c.tag_name().name() == name)
}

fn text_of(n: roxmltree::Node) -> String {
    nfd(&n.children().filter(|c| c.is_text()).map(|c| c.text().unwrap_or("")).collect::<String>())
}

/// The `value` attributes of `<name><option value=…/></name>` (the first
/// such element only, as biber reads `$v->[0]{option}`).
fn option_values(root: roxmltree::Node, name: &str) -> Option<Vec<String>> {
    let n = kids(root, name).next()?;
    Some(kids(n, "option").map(|o| nfd(o.attribute("value").unwrap_or(""))).collect())
}

impl Config {
    /// Apply a config file's text (`_config_file_set`). Returns an error
    /// message when the XML cannot be read. Its data model is appended to
    /// `configfile_datamodels`.
    pub fn apply_configfile(&mut self, text: &str) -> Result<(), String> {
        let text = nfd(text);
        let cf = bcf::parse(&text)?;
        let doc = roxmltree::Document::parse_with_options(&text, roxmltree::ParsingOptions { allow_dtd: true, ..Default::default() }).map_err(|e| e.to_string())?;
        let root = doc.root_element();
        // option scopes first (biber does not record their datatypes here)
        for so in &cf.optionscopes {
            let v = self.scopes.optscope.entry(so.name.clone()).or_default();
            if !v.contains(&so.scope) {
                v.push(so.scope.clone());
            }
            self.scopes.scopeopt.entry(so.scope.clone()).or_default().insert(so.name.clone(), so.clone());
        }
        self.configfile_dfs.extend(cf.datafieldsets.iter().cloned());
        for t in &cf.labelalphatemplates {
            let v = BlxVal::LabelAlpha(Rc::new(t.clone()));
            if t.ltype == "global" {
                self.set_blx(None, "labelalphatemplate", v, None);
            } else {
                self.set_blx(None, "labelalphatemplate", v, Some(("ENTRYTYPE", t.ltype.as_str())));
            }
        }
        for (n, p) in &cf.labelalphanametemplates {
            self.labelalphanametemplate.insert(n.clone(), p.clone());
        }
        for (n, p) in &cf.uniquenametemplates {
            self.uniquenametemplate.insert(n.clone(), p.clone());
        }
        for (n, p) in &cf.namehashtemplates {
            self.namehashtemplate.insert(n.clone(), p.clone());
        }
        for (n, t) in &cf.sortingnamekeytemplates {
            self.sortingnamekeytemplate.insert(n.clone(), t.clone());
        }
        for tr in kids(root, "transliteration") {
            let et = tr.attribute("entrytype").unwrap_or("*").to_string();
            let tl: Vec<Translit> = kids(tr, "translit")
                .map(|t| Translit { langids: t.attribute("langids").map(str::to_string), target: t.attribute("target").unwrap_or("").to_string(), from: t.attribute("from").unwrap_or("").to_string(), to: t.attribute("to").unwrap_or("").to_string() })
                .collect();
            let v = BlxVal::Translit(Rc::new(tl));
            if et == "*" {
                self.set_blx(None, "translit", v, None);
            } else {
                self.set_blx(None, "translit", v, Some(("ENTRYTYPE", et.as_str())));
            }
        }
        if let Some(n) = kids(root, "nosort").next() {
            self.nosort = kids(n, "option").map(|o| (nfd(o.attribute("name").unwrap_or("")), nfd(o.attribute("value").unwrap_or("")))).collect();
            self.mark_configfile("nosort");
        }
        if let Some(v) = option_values(root, "noinit") {
            self.noinit = v;
            self.mark_configfile("noinit");
        }
        if let Some(v) = option_values(root, "nolabel") {
            self.nolabel = v;
            self.mark_configfile("nolabel");
        }
        if let Some(v) = option_values(root, "nolabelwidthcount") {
            self.nolabelwidthcount = v;
            self.mark_configfile("nolabelwidthcount");
        }
        if let Some(n) = kids(root, "collate_options").next() {
            for o in kids(n, "option") {
                self.collate_options.insert(o.attribute("name").unwrap_or("").to_string(), nfd(o.attribute("value").unwrap_or("")));
            }
            self.mark_configfile("collate_options");
        }
        if let Some(maps) = &cf.sourcemap {
            let user: Vec<_> = maps.iter().filter(|m| m.level != "driver" && m.level != "style").cloned().collect();
            self.sourcemap = Some(user);
            self.mark_configfile("sourcemap");
        }
        if let Some(i) = &cf.inheritance {
            self.inheritance = i.clone();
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
        // plain options before the sorting templates, so that a sortlocale
        // given here is their default locale
        for c in root.children().filter(|c| c.is_element()) {
            let k = c.tag_name().name();
            if SPECIAL.contains(&k) {
                continue;
            }
            if !c.children().any(|x| x.is_element()) && !text_of(c).is_empty() {
                self.set_configfile(k, text_of(c));
            }
        }
        let sortlocale = self.blx_str(None, "sortlocale", None, None);
        for (n, loc, spec) in &cf.sortingtemplates {
            let l = loc.clone().filter(|l| !l.is_empty()).unwrap_or_else(|| sortlocale.clone());
            self.sortingtemplate.insert(n.clone(), SortingTemplate { locale: crate::utils::locale2bcp47(&l), spec: spec.clone() });
        }
        if let Some(dm) = cf.datamodel {
            self.configfile_datamodels.push(dm);
        }
        Ok(())
    }

    /// The hard-coded biblatex option defaults set after the config files
    /// (`%CONFIG_DEFAULT_BIBLATEX`), where the config files did not set them
    /// and an option scope makes them global.
    pub fn apply_blx_defaults(&mut self) {
        const D: &[(&str, &str)] = &[
            ("sortingtemplatename", "tool"),
            ("useauthor", "1"),
            ("useeditor", "1"),
            ("usetranslator", "1"),
            ("maxbibnames", "100"),
            ("maxitems", "100"),
            ("minbibnames", "100"),
            ("maxalphanames", "100"),
            ("maxcitenames", "100"),
            ("maxsortnames", "100"),
            ("minalphanames", "100"),
            ("mincitenames", "100"),
            ("minsortnames", "100"),
            ("minitems", "100"),
            ("useprefix", "0"),
        ];
        for (k, v) in D {
            if self.get_blx(None, k, None, None).is_none() {
                self.set_blx(None, k, BlxVal::Str(v.to_string()), None);
            }
        }
    }
}
