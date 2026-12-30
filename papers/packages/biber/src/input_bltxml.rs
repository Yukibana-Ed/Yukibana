//! Biber::Input::file::biblatexml: reading biblatexml data sources, their
//! XPath source maps, and turning `bltx:entry` elements into biber entries.

use crate::bcf::SourceMaps;
use crate::biber::{Biber, Fatal};
use crate::bltxml_dom::{Child, Dom, NodeRef};
use crate::entry::{Entry, Name, NamePart, Names, Value, XDataRef};
use crate::input::{MapLoop, imatch, ireplace, maploopreplace};
use crate::regex::PerlRegex;
use crate::unicode::{lc, nfc, nfd};
use crate::utils;

/// `_norm`: lower case, without the `bltx:` prefix.
fn norm(name: &str) -> String {
    let l = lc(name);
    l.strip_prefix("bltx:").map(str::to_string).unwrap_or(l)
}

fn truthy(s: &str) -> bool {
    !s.is_empty() && s != "0"
}

fn el_of(n: Option<NodeRef>) -> Option<usize> {
    match n {
        Some(NodeRef::El(e)) => Some(e),
        _ => None,
    }
}

impl Biber<'_> {
    fn bltxml_sourcemaps(&self) -> Vec<SourceMaps> {
        let mut out = Vec::new();
        if let Some(sm) = &self.cfg.sourcemap {
            out.extend(sm.iter().filter(|m| m.datatype == "biblatexml" && m.level == "user").cloned());
            out.extend(sm.iter().filter(|m| m.datatype == "biblatexml" && m.level == "style").cloned());
            if let Some(m) = sm.iter().find(|m| m.datatype == "biblatexml" && m.level == "driver") {
                out.push(m.clone());
            }
        }
        out
    }

    /// `extract_entries` of the biblatexml driver: read `filename` and create
    /// entries for `keys` (all entries when the section takes all keys).
    /// Returns the keys not found. A file that is not well-formed XML is an
    /// error.
    pub fn extract_entries_bltxml(&mut self, filename: &str, keys: Vec<String>) -> Result<Vec<String>, Fatal> {
        let mut rkeys = keys.clone();
        let Some(bytes) = self.files.read(filename) else {
            self.error(&format!("Cannot find '{}'!", filename))?;
            return Ok(rkeys);
        };
        if bytes.is_empty() {
            self.warn(&format!("Data source '{}' is empty, ignoring", filename), None);
            return Ok(rkeys);
        }
        let smaps = self.bltxml_sourcemaps();
        self.info(&format!("Found BibLaTeXML data file '{}'", filename));
        let text = nfd(&String::from_utf8_lossy(&bytes));
        let mut dom = match Dom::parse(&text) {
            Ok(d) => d,
            Err(m) => {
                self.error(&format!("Failed to parse BibLaTeXML file '{}': {}", filename, m))?;
                return Ok(rkeys);
            }
        };
        let entries: Vec<usize> = dom.find(0, "/bltx:entries/bltx:entry").into_iter().filter_map(|n| el_of(Some(n))).collect();
        if self.section().allkeys {
            for entry in entries {
                let Some(key) = dom.attr(entry, "id").map(str::to_string) else {
                    self.warn(&format!("Invalid or undefined BibLaTeXML entry key in file '{}', skipping ...", filename), None);
                    continue;
                };
                if self.section().citekey_alias.contains_key(&key) {
                    self.warn(&format!("Citekey alias '{}' is also a real entry key, skipping ...", key), None);
                }
                let ids: Vec<String> = dom.find(entry, "./bltx:ids/bltx:key").iter().map(|n| dom.value(n)).collect();
                for id in ids {
                    if self.section().everykey.contains(&id) {
                        self.warn(&format!("Citekey alias '{}' is also a real entry key, skipping ...", id), None);
                        continue;
                    }
                    if let Some(other) = self.section().citekey_alias.get(&id).cloned() {
                        if other != key {
                            self.warn(&format!("Citekey alias '{}' already has an alias '{}', skipping ...", id, other), None);
                        }
                    } else {
                        self.section_mut().citekey_alias.insert(id, key.clone());
                    }
                }
                if let Some(okey) = self.section().has_badcasekey(&key) {
                    self.warn(&format!("Possible typo (case mismatch): '{}' and '{}' in file '{}', skipping '{}' ...", key, okey, filename, key), None);
                }
                if self.section().everykey.contains(&key) {
                    self.warn(&format!("Duplicate entry key: '{}' in file '{}', skipping ...", key, filename), None);
                    continue;
                }
                self.section_mut().add_everykey(&key);
                self.section_mut().keytods.insert(key.clone(), filename.to_string());
                self.bltxml_create_entry(&key, &mut dom, entry, filename, &smaps, &mut rkeys)?;
                self.bltxml_key_order.entry(filename.to_string()).or_default().push(key);
            }
            let ok = self.bltxml_key_order.get(filename).cloned().unwrap_or_default();
            self.section_mut().add_citekeys(&ok);
        } else {
            for wanted in keys.iter() {
                let found: Vec<usize> = entries.iter().copied().filter(|e| dom.attr(*e, "id") == Some(wanted.as_str())).collect();
                if let Some(&entry) = found.first() {
                    if found.len() > 1 {
                        let ids: Vec<String> = found.iter().map(|e| dom.attr(*e, "id").unwrap_or("").to_string()).collect();
                        self.warn(&format!("Found more than one entry for key '{}' in '{}': {} - skipping duplicates ...", wanted, filename, ids.join(",")), None);
                    }
                    if !self.section().bibentries.contains_key(wanted) {
                        self.section_mut().keytods.insert(wanted.clone(), filename.to_string());
                        self.bltxml_create_entry(wanted, &mut dom, entry, filename, &smaps, &mut rkeys)?;
                    }
                    rkeys.retain(|k| k != wanted);
                }
            }
        }
        Ok(rkeys)
    }

    /// `create_entry`: apply the source maps to the entry element (and any
    /// entries they create), then build the biber entries.
    fn bltxml_create_entry(&mut self, key: &str, dom: &mut Dom, entry: usize, datasource: &str, smaps: &[SourceMaps], rkeys: &mut Vec<String>) -> Result<(), Fatal> {
        let secnum = self.cur_secnum();
        let mut newentries: Vec<(String, usize)> = Vec::new();
        for smap in smaps {
            let level = smap.level.clone();
            let smap_over = smap.map_overwrite.as_deref().is_some_and(truthy);
            'map: for map in &smap.maps {
                if let Some(rs) = &map.refsection {
                    if utils::perl_num(rs) != utils::perl_num(&secnum) {
                        continue;
                    }
                }
                let et = dom.attr(entry, "entrytype").unwrap_or("").to_string();
                if !map.per_type.is_empty() && !map.per_type.iter().any(|t| lc(t) == et) {
                    continue;
                }
                if map.per_nottype.iter().any(|t| lc(t) == et) {
                    continue;
                }
                if !map.per_datasource.is_empty() && !map.per_datasource.iter().any(|d| d == datasource) {
                    continue;
                }
                let overwrite = match map.map_overwrite.as_deref() {
                    Some(v) => truthy(v),
                    None => smap_over,
                };
                let mut last_type = et;
                let mut last_field: Option<String> = None;
                let mut last_fieldval: Option<String> = None;
                let mut imatches: Vec<Option<String>> = Vec::new();
                let maploop: Vec<Option<String>> = match &map.map_foreach {
                    Some(fe) => {
                        let fe = if fe.contains('/') { fe.clone() } else { format!("./bltx:{}", fe) };
                        let nodes = dom.find(entry, &fe);
                        if nodes.is_empty() {
                            vec![Some(String::new())]
                        } else {
                            let s: String = nodes.iter().map(|n| dom.value(n)).collect();
                            PerlRegex::new(r"\s*,\s*").map(|r| r.split(&s)).unwrap_or_default().into_iter().map(Some).collect()
                        }
                    }
                    None => vec![Some(String::new())],
                };
                for ml in &maploop {
                    let ml = ml.as_deref();
                    let ml = if self.version.behaviour().legacy_sourcemap_loop { MapLoop::Legacy(ml.filter(|m| utils::perl_true(m))) } else { MapLoop::Value(ml) };
                    let mut uv: Option<String> = None;
                    for step in &map.steps {
                        let g = |k: &str| step.get(k).map(String::as_str);
                        let flag = |k: &str| step.get(k).is_some_and(|v| truthy(v) || utils::bool_norm(v));
                        let final_ = flag("map_final");
                        let mut cnt = self.mapuniqcount;
                        macro_rules! mlr {
                            ($k:expr) => {
                                g($k).map(|s| maploopreplace(s, ml, &mut uv, &mut cnt)).filter(|s| !s.is_empty())
                            };
                        }
                        if flag("map_entry_null") {
                            return Ok(());
                        }
                        if let Some(newkey) = mlr!("map_entry_new") {
                            let Some(nt) = mlr!("map_entry_newtype") else {
                                self.mapuniqcount = cnt;
                                self.warn(&format!("Source mapping (type={}, key={}): Missing type for new entry '{}', skipping step ...", level, key, newkey), None);
                                continue;
                            };
                            let ne = dom.new_el("bltx:entry");
                            dom.set_attr(ne, "id", &nfc(&newkey));
                            dom.set_attr(ne, "entrytype", &nfc(&nt));
                            rkeys.retain(|k| *k != newkey);
                            if self.section().allkeys {
                                self.section_mut().add_citekeys(std::slice::from_ref(&newkey));
                            }
                            newentries.retain(|(k, _)| *k != newkey);
                            newentries.push((newkey, ne));
                        }
                        if let Some(prefix) = mlr!("map_entry_clone") {
                            let ck = format!("{}{}", prefix, key);
                            self.bltxml_entry_from_node(dom, entry, false)?;
                            rkeys.retain(|k| *k != ck);
                            if self.section().allkeys {
                                self.section_mut().add_citekeys(&[ck]);
                            }
                        }
                        let (etarget, etargetkey) = match mlr!("map_entrytarget") {
                            Some(tk) => match newentries.iter().find(|(k, _)| *k == tk) {
                                Some((_, e)) => (*e, tk),
                                None => {
                                    self.mapuniqcount = cnt;
                                    self.warn(&format!("Source mapping (type={}, key={}): Dynamically created entry target '{}' does not exist skipping step ...", level, key, tk), None);
                                    continue;
                                }
                            },
                            None => (entry, key.to_string()),
                        };
                        if let Some(ts) = mlr!("map_type_source") {
                            let ts = lc(&ts);
                            if dom.attr(etarget, "entrytype").unwrap_or("") != ts {
                                self.mapuniqcount = cnt;
                                if final_ {
                                    continue 'map;
                                }
                                continue;
                            }
                            last_type = dom.attr(etarget, "entrytype").unwrap_or("").to_string();
                            let t = lc(&mlr!("map_type_target").unwrap_or_default());
                            dom.set_attr(etarget, "entrytype", &nfc(&t));
                        }
                        let nf = mlr!("map_notfield");
                        let fs = mlr!("map_field_source");
                        let ft = mlr!("map_field_target");
                        let fset = mlr!("map_field_set");
                        let fval = g("map_field_value").map(|s| maploopreplace(s, ml, &mut uv, &mut cnt)).unwrap_or_default();
                        let mmatch_raw = g("map_notmatch").or(g("map_matchi")).or(g("map_notmatchi")).or(g("map_match")).filter(|s| !s.is_empty()).map(str::to_string);
                        let mmatch = mmatch_raw.map(|s| maploopreplace(&s, ml, &mut uv, &mut cnt)).filter(|s| !s.is_empty());
                        let mreplace = g("map_replace").map(|s| maploopreplace(s, ml, &mut uv, &mut cnt));
                        self.mapuniqcount = cnt;
                        let fail_final = final_;
                        let mut fieldcontinue = false;
                        let mut xp_fs: Option<String> = None;
                        if let Some(p) = nf.map(|n| self.bltx_getpath(&n)) {
                            if dom.exists(etarget, &p) {
                                if fail_final {
                                    continue 'map;
                                }
                                continue;
                            }
                            fieldcontinue = true;
                        }
                        let sec = self.section();
                        let fails = (flag("map_entrykey_citedornocited") && !sec.is_specificcitekey(key))
                            || (flag("map_entrykey_cited") && !sec.is_cite(key))
                            || (flag("map_entrykey_nocited") && (sec.is_cite(key) || (!sec.is_nocite(key) && !sec.allkeys_nocite)))
                            || (flag("map_entrykey_allnocited") && !sec.allkeys_nocite)
                            || (flag("map_entrykey_starnocited") && sec.allkeys_nocite && (sec.is_cite(key) || sec.is_nocite(key)));
                        if fails {
                            if fail_final {
                                continue 'map;
                            }
                            continue;
                        }
                        if let Some(p) = fs.map(|f| self.bltx_getpath(&f)) {
                            if !dom.exists(etarget, &p) {
                                if fail_final {
                                    continue 'map;
                                }
                                continue;
                            }
                            xp_fs = Some(p);
                            fieldcontinue = true;
                        }
                        if fieldcontinue {
                            let src = xp_fs.clone().unwrap_or_default();
                            last_field = dom.find1(etarget, &src).map(|n| dom.node_name(&n));
                            last_fieldval = Some(dom.findvalue(etarget, &src));
                            let lfv = last_fieldval.clone().unwrap_or_default();
                            let negmatch = g("map_notmatch").is_some_and(|s| !s.is_empty());
                            let ci = g("map_matchi").or(g("map_notmatchi")).is_some_and(|s| !s.is_empty());
                            if let Some(m) = mmatch {
                                if let Some(r) = mreplace {
                                    if lc(&src) == "./@id" {
                                        continue;
                                    }
                                    let nv = ireplace(self, &lfv, &m, &r, ci);
                                    if let Err(e) = self.bltx_changenode(dom, etarget, &src, &nv) {
                                        self.warn(&format!("Source mapping (type={}, key={}): {}", level, etargetkey, e), None);
                                    }
                                } else {
                                    let m2 = crate::input::subst_captures(&m, &imatches, true);
                                    let res = imatch(&lfv, &m2, negmatch, false);
                                    if res.is_empty() {
                                        if fail_final {
                                            continue 'map;
                                        }
                                        continue;
                                    }
                                    imatches = res;
                                }
                            }
                            if let Some(t) = ft.map(|t| self.bltx_getpath(&t)) {
                                if lc(&t) == "./@id" {
                                    continue;
                                }
                                if dom.exists(etarget, &t) && !overwrite {
                                    continue;
                                }
                                if let Err(e) = self.bltx_changenode(dom, etarget, &t, &src) {
                                    self.warn(&format!("Source mapping (type={}, key={}): {}", level, key, e), None);
                                }
                                if let Some(n) = dom.find1(etarget, &src) {
                                    dom.unbind_ref(&n);
                                }
                            }
                        }
                        if let Some(p) = fset.map(|f| self.bltx_getpath(&f)) {
                            if flag("map_null") {
                                if let Some(n) = dom.find1(etarget, &p) {
                                    dom.unbind_ref(&n);
                                }
                            } else {
                                if dom.exists(etarget, &p) && !overwrite {
                                    if fail_final {
                                        continue 'map;
                                    }
                                    continue;
                                }
                                let strict = flag("map_appendstrict");
                                let orig = if flag("map_append") || strict { dom.findvalue(etarget, &p) } else { String::new() };
                                let (val, wkey) = if flag("map_origentrytype") {
                                    if !truthy(&last_type) {
                                        continue;
                                    }
                                    (last_type.clone(), key.to_string())
                                } else if flag("map_origfieldval") {
                                    match last_fieldval.clone().filter(|v| truthy(v)) {
                                        Some(v) => (v, etargetkey.clone()),
                                        None => continue,
                                    }
                                } else if flag("map_origfield") {
                                    match last_field.clone().filter(|v| truthy(v)) {
                                        Some(v) => (v, etargetkey.clone()),
                                        None => continue,
                                    }
                                } else {
                                    (crate::input::subst_captures(&fval, &imatches, false), key.to_string())
                                };
                                let v = utils::appendstrict_check(strict, &orig, &val);
                                if let Err(e) = self.bltx_changenode(dom, etarget, &p, &v) {
                                    self.warn(&format!("Source mapping (type={}, key={}): {}", level, wkey, e), None);
                                }
                            }
                        }
                    }
                }
            }
        }
        self.bltxml_entry_from_node(dom, entry, true)?;
        for (_, e) in newentries {
            self.bltxml_entry_from_node(dom, e, false)?;
        }
        Ok(())
    }

    /// `_getpath`: a field name as an XPath (names lists as
    /// `bltx:names[@type=...]`); XPaths and non-field strings unchanged.
    fn bltx_getpath(&self, s: &str) -> String {
        if s.contains('/') {
            return s.to_string();
        }
        if self.dm.is_field(s) {
            if self.dm.field_is_type("list", "name", s) {
                format!("./bltx:names[@type='{}']", s)
            } else {
                format!("./bltx:{}", s)
            }
        } else {
            s.to_string()
        }
    }

    /// `_changenode`: set the node at `target` to `value` (a string, or an
    /// XPath whose first node's children are copied), creating the path
    /// when absent. Returns the message biber warns with when the value
    /// cannot go there.
    fn bltx_changenode(&self, dom: &mut Dom, e: usize, target: &str, value: &str) -> Result<(), String> {
        let mut value = value.to_string();
        if self.dm.is_field(&value) && self.dm.field_is_type("list", "name", &value) {
            value = self.bltx_getpath(&value);
        }
        let mut complex: Option<usize> = None;
        if value.contains('/') {
            complex = match dom.find1(e, &value) {
                Some(NodeRef::El(src)) => Some(dom.clone_deep(src)),
                Some(n) => {
                    let v = dom.value(&n);
                    let c = dom.new_el("");
                    dom.append_text(c, &v);
                    Some(c)
                }
                None => None,
            };
        }
        let move_children = |dom: &mut Dom, from: usize, to: usize| {
            for c in std::mem::take(&mut dom.els[from].children) {
                match c {
                    Child::El(i) => {
                        dom.els[i].parent = None;
                        dom.append(to, i);
                    }
                    Child::Text(t) => dom.append_text(to, &t),
                }
            }
        };
        if let Some(n) = dom.find1(e, target) {
            match n {
                NodeRef::Attr(el, a) => {
                    if complex.is_some() {
                        return Err(format!("Tried to replace '{}' Attribute node with complex data", target));
                    }
                    dom.set_attr(el, &a, &nfc(&value));
                }
                NodeRef::El(el) => match complex {
                    Some(c) => {
                        dom.els[el].children.clear();
                        move_children(dom, c, el);
                    }
                    None => match dom.els[el].children.iter().position(|c| matches!(c, Child::Text(_))) {
                        Some(i) => dom.els[el].children[i] = Child::Text(nfc(&value)),
                        None => dom.append_text(el, &nfc(&value)),
                    },
                },
                NodeRef::Text(el, i) => {
                    if complex.is_some() {
                        return Err(format!("Tried to replace '{}' Text node with complex data", target));
                    }
                    dom.els[el].children[i] = Child::Text(nfc(&value));
                }
            }
            return Ok(());
        }
        let t = target.strip_prefix("./").unwrap_or(target);
        let nodes: Vec<&str> = t.split('/').collect();
        let mut nodepath = ".".to_string();
        let mut nodeparent = ".".to_string();
        static NAMES: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        let names_re = NAMES.get_or_init(|| regex::Regex::new(r"names\[@type\s*=\s*'(.+)'\]").expect("static"));
        for (i, node) in nodes.iter().enumerate() {
            let terminal = i + 1 == nodes.len();
            nodepath.push('/');
            nodepath.push_str(node);
            if !dom.exists(e, &nodepath) {
                let Some(parent) = el_of(dom.find1(e, &nodeparent)) else {
                    nodeparent.push('/');
                    nodeparent.push_str(node);
                    continue;
                };
                if let Some(np) = node.strip_prefix("bltx:") {
                    let f = names_re.captures(np).and_then(|c| c.get(1)).map(|m| m.as_str().to_string()).unwrap_or_else(|| np.to_string());
                    if self.dm.field_is_fieldtype("list", &f) && self.dm.field_is_datatype("name", &f) {
                        let nn = dom.new_el("bltx:names");
                        dom.append(parent, nn);
                        dom.set_attr(nn, "type", &f);
                        if terminal {
                            match complex {
                                Some(c) => move_children(dom, c, nn),
                                None => return Err(format!("Tried to map to complex target '{}' with string value", target)),
                            }
                        }
                    } else {
                        let nn = dom.new_el(&format!("bltx:{}", np));
                        dom.append(parent, nn);
                        if terminal {
                            match complex {
                                Some(c) => move_children(dom, c, nn),
                                None => dom.append_text(nn, &nfc(&value)),
                            }
                        }
                    }
                } else if let Some(a) = node.strip_prefix('@') {
                    if terminal {
                        dom.set_attr(parent, a, &nfc(&value));
                    }
                } else if node.ends_with("text()") && terminal {
                    dom.append_text(parent, &nfc(&value));
                }
            }
            nodeparent.push('/');
            nodeparent.push_str(node);
        }
        Ok(())
    }

    /// The last loop of `create_entry`: build and add the biber entry for an
    /// entry element. `options`: whether to process the element's
    /// `bltx:options` (biber reads them from the mapped entry only).
    fn bltxml_entry_from_node(&mut self, dom: &Dom, e: usize, options: bool) -> Result<(), Fatal> {
        let secnum = self.cur_secnum();
        let k = dom.attr(e, "id").unwrap_or("").to_string();
        let mut be = Entry::default();
        be.set_field("citekey", Value::Str(k.clone()));
        be.set_field("entrytype", Value::Str(dom.attr(e, "entrytype").unwrap_or("").to_string()));
        let mut fields: Vec<String> = Vec::new();
        for c in dom.child_els(e) {
            let f = if norm(&dom.els[c].name) == "names" {
                match dom.attr(c, "type") {
                    Some(t) => t.to_string(),
                    None => continue,
                }
            } else {
                dom.els[c].name.clone()
            };
            if !fields.contains(&f) {
                fields.push(f);
            }
        }
        for f in &fields {
            let nf = norm(f);
            if nf == "options" && options {
                if let Some(n) = dom.find1(e, "./bltx:options") {
                    let v = dom.value(&n);
                    let opts = PerlRegex::new(r"\s*,\s*").map(|r| r.split(&v)).unwrap_or_default();
                    self.process_entry_options(&k, &opts, &secnum);
                }
            }
            if !self.dm.is_field(&nf) {
                continue;
            }
            match nf.as_str() {
                "related" => self.bltx_related(&mut be, dom, e, f),
                "annotation" => self.bltx_annotation(&mut be, dom, e, f, &k),
                _ => {
                    let ft = self.dm.get_fieldtype(&nf).unwrap_or("").to_string();
                    let fmt = self.dm.get_fieldformat(&nf).filter(|s| !s.is_empty()).unwrap_or("default").to_string();
                    let dt = self.dm.get_datatype(&nf).unwrap_or("").to_string();
                    match (ft.as_str(), fmt.as_str(), dt.as_str()) {
                        ("field", "default", "date") => self.bltx_datetime(&mut be, dom, e, f, &k),
                        ("field", "default", "range") => self.bltx_range(&mut be, dom, e, f),
                        ("field", "default", "uri") => self.bltx_literal(&mut be, dom, e, f, true),
                        ("field", "default", "code" | "entrykey" | "integer" | "key" | "literal" | "verbatim") => self.bltx_literal(&mut be, dom, e, f, false),
                        ("field", "xsv", "entrykey" | "keyword" | "option") => {
                            let Some(n) = el_of(dom.find1(e, &format!("./{}", f))) else { continue };
                            if nf == "xdata" {
                                let v = self.bltx_split_list(&mut be, dom, n, f, true);
                                be.xdatarefs.push(XDataRef { reffield: "xdata".into(), refposition: 0, xdataentries: v.clone(), xdatafield: None, xdataposition: "0".into(), resolved: false });
                                be.set_datafield(&nf, Value::List(v));
                            } else {
                                let v = self.bltx_split_list(&mut be, dom, n, f, false);
                                be.set_datafield(&nf, Value::List(v));
                            }
                        }
                        ("list", "default", "entrykey" | "key" | "literal") => {
                            let Some(n) = el_of(dom.find1(e, &format!("./{}", f))) else { continue };
                            let v = self.bltx_split_list(&mut be, dom, n, f, false);
                            be.set_datafield(&nf, Value::List(v));
                        }
                        ("list", "default", "name") => self.bltx_name(&mut be, dom, e, f, &k),
                        _ => {}
                    }
                }
            }
        }
        be.set_field("datatype", Value::Str("biblatexml".into()));
        self.section_mut().bibentries.insert(k, be);
        Ok(())
    }

    fn xdata_value(&self, v: &str) -> String {
        format!("{}{}{}", self.cfg.gets("xdatamarker"), self.cfg.gets("xnamesep"), v)
    }

    /// `_split_list`: the items of `./bltx:list/bltx:item`, or the element's
    /// text as the only item.
    fn bltx_split_list(&mut self, be: &mut Entry, dom: &Dom, node: usize, f: &str, noxdata: bool) -> Vec<String> {
        let items = dom.find(node, "./bltx:list/bltx:item");
        if items.is_empty() {
            return vec![dom.text(node)];
        }
        let mut out = Vec::new();
        for (i, it) in items.iter().enumerate() {
            let NodeRef::El(ie) = it else { continue };
            match dom.attr(*ie, "xdata").filter(|v| truthy(v)) {
                Some(x) => {
                    let xv = self.xdata_value(x);
                    if !noxdata {
                        self.add_xdata_ref(be, &norm(f), &xv, Some(i));
                    }
                    out.push(xv);
                }
                None => out.push(dom.text(*ie)),
            }
        }
        out
    }

    /// `_literal` and `_uri`.
    fn bltx_literal(&mut self, be: &mut Entry, dom: &Dom, e: usize, f: &str, uri: bool) {
        let Some(n) = el_of(dom.find1(e, &format!("./{}", f))) else { return };
        let mut v = dom.text(n);
        if let Some(x) = dom.attr(n, "xdata").filter(|v| truthy(v)) {
            v = self.xdata_value(x);
            self.add_xdata_ref(be, &norm(f), &v, None);
        } else if uri && !v.contains('%') {
            v = crate::bbl::uri_escape(&v);
        }
        be.set_datafield(&norm(f), Value::Str(v));
    }

    /// `_range`.
    fn bltx_range(&mut self, be: &mut Entry, dom: &Dom, e: usize, f: &str) {
        let Some(n) = el_of(dom.find1(e, &format!("./{}", f))) else { return };
        if let Some(x) = dom.attr(n, "xdata").filter(|v| truthy(v)) {
            let v = self.xdata_value(x);
            self.add_xdata_ref(be, &norm(f), &v, None);
            be.set_datafield(&norm(f), Value::Str(v));
            return;
        }
        let items = dom.find(n, "./bltx:list/bltx:item");
        if items.is_empty() {
            return;
        }
        let rl: Vec<(String, Option<String>)> = items
            .iter()
            .filter_map(|it| el_of(Some(it.clone())))
            .map(|it| (dom.findvalue(it, "./bltx:start"), Some(dom.findvalue(it, "./bltx:end"))))
            .collect();
        be.set_datafield(&norm(f), Value::Range(rl));
    }

    /// `_related`.
    fn bltx_related(&mut self, be: &mut Entry, dom: &Dom, e: usize, f: &str) {
        let Some(n) = el_of(dom.find1(e, &format!("./{}", f))) else { return };
        let sep = PerlRegex::new(self.cfg.gets("xsvsep")).unwrap_or_else(|_| PerlRegex::new(r"\s*,\s*").expect("static"));
        for it in dom.find(n, "./bltx:list/bltx:item") {
            let NodeRef::El(ie) = it else { continue };
            be.set_datafield("related", Value::List(sep.split(dom.attr(ie, "ids").unwrap_or(""))));
            be.set_datafield("relatedtype", Value::Str(dom.attr(ie, "type").unwrap_or("").to_string()));
            if let Some(s) = dom.attr(ie, "string").filter(|s| truthy(s)) {
                be.set_datafield("relatedstring", Value::Str(s.to_string()));
            }
            if dom.attr(ie, "options").is_some_and(truthy) {
                be.set_datafield("relatedoptions", Value::List(sep.split(dom.attr(ie, "relatedoptions").unwrap_or(""))));
            }
        }
    }

    /// `_annotation`.
    fn bltx_annotation(&mut self, be: &mut Entry, dom: &Dom, e: usize, f: &str, key: &str) {
        for n in dom.find(e, &format!("./{}", f)) {
            let NodeRef::El(ne) = n else { continue };
            let ann = dom.text(ne);
            let field = dom.attr(ne, "field").filter(|v| truthy(v));
            let Some(field) = field else {
                be.set_datafield(&norm(f), Value::Str(ann));
                continue;
            };
            let name = dom.attr(ne, "name").filter(|v| truthy(v)).unwrap_or("default").to_string();
            let literal = dom.attr(ne, "literal").filter(|v| truthy(v)).unwrap_or("0").to_string();
            let item = dom.attr(ne, "item").filter(|v| truthy(v)).map(str::to_string);
            let part = dom.attr(ne, "part").filter(|v| truthy(v)).map(str::to_string);
            let (scope, count, part) = match (part, item) {
                (Some(p), it) => ("part", it.unwrap_or_default(), p),
                (None, Some(it)) => ("item", it, String::new()),
                (None, None) => ("field", String::new(), String::new()),
            };
            self.annotations
                .entry(scope.to_string())
                .or_default()
                .entry(key.to_string())
                .or_default()
                .entry(field.to_string())
                .or_default()
                .entry(name)
                .or_default()
                .entry(count)
                .or_default()
                .insert(part, (ann, literal));
        }
    }

    fn julian_start(&self) -> Option<(i64, u32, u32)> {
        if !self.cfg.blx_flag(None, "julian", None, None) {
            return None;
        }
        let gs = self.cfg.blx_str(None, "gregorianstart", None, None);
        let p: Vec<&str> = gs.split(utils::is_dash).collect();
        match (p.first().and_then(|y| y.parse().ok()), p.get(1).and_then(|m| m.parse().ok()), p.get(2).and_then(|d| d.parse().ok())) {
            (Some(y), Some(m), Some(d)) => Some((y, m, d)),
            _ => Some((1582, 10, 15)),
        }
    }

    /// `_datetime`: every `bltx:date` element, by its `type`.
    fn bltx_datetime(&mut self, be: &mut Entry, dom: &Dom, e: usize, f: &str, key: &str) {
        let ds = self.section().keytods.get(key).cloned().unwrap_or_default();
        let bee = be.entrytype().to_string();
        let julian = self.julian_start();
        for n in dom.find(e, &format!("./{}", f)) {
            let NodeRef::El(ne) = n else { continue };
            let dt = dom.attr(ne, "type").unwrap_or("").to_string();
            be.set_field(&format!("{}datesplit", dt), Value::Str("1".into()));
            let start = el_of(dom.find1(ne, "./bltx:start"));
            let stext = match start {
                Some(s) => dom.text(s),
                None => dom.text(ne),
            };
            let r = crate::dates::parse_date_range(&stext, julian, self.version.behaviour().season_dateparts);
            if r.dateunknown {
                be.set_field(&format!("{}dateunknown", dt), Value::Str("1".into()));
            }
            if r.enddateunknown {
                be.set_field(&format!("{}enddateunknown", dt), Value::Str("1".into()));
            }
            match r.start.clone().flatten() {
                Some(sd) => {
                    if let Some(u) = &r.unspec {
                        be.set_field(&format!("{}dateunspecified", dt), Value::Str(u.clone()));
                    }
                    bltx_set_date(be, &dt, "", &sd, self.version.behaviour().season_dateparts);
                }
                None => {
                    let what = if start.is_some() { format!("Datamodel: {} entry '{}' ({}): Invalid format '{}' of date field '{}' range start - ignoring", bee, key, ds, stext, f) } else { format!("{} entry '{}' ({}): Invalid format '{}' of date field '{}' - ignoring", bee, key, ds, stext, f) };
                    self.warn(&what, Some(be));
                }
            }
            if start.is_some() {
                let etext = dom.findvalue(ne, "./bltx:end");
                match crate::dates::parse_date_single(&etext, julian, self.version.behaviour().season_dateparts) {
                    Some(Some(ed)) => bltx_set_date(be, &dt, "end", &ed, self.version.behaviour().season_dateparts),
                    Some(None) => be.set_datafield(&format!("{}endyear", dt), Value::Str(String::new())),
                    None => self.warn(&format!("{} entry '{}' ({}): Invalid format '{}' of date field '{}' range end - ignoring", bee, key, ds, etext, f), Some(be)),
                }
            }
        }
    }

    /// `_name`.
    fn bltx_name(&mut self, be: &mut Entry, dom: &Dom, e: usize, f: &str, key: &str) {
        let Some(node) = el_of(dom.find1(e, &format!("./bltx:names[@type='{}']", f))) else { return };
        let nf = norm(f);
        let mut names = Names { id: self.new_id(), ntype: f.to_string(), ..Default::default() };
        let nlopts: Vec<(String, Option<String>)> = self.cfg.scopes.scopeopt.get("NAMELIST").map(|m| m.iter().map(|(k, s)| (k.clone(), s.backendin.clone())).collect()).unwrap_or_default();
        for (o, bin) in &nlopts {
            if let Some(v) = dom.attr(node, o) {
                for (on, ov) in self.expand_option_input(o, v, bin.as_deref()) {
                    names.options.insert(on, ov);
                }
            }
        }
        for (i, nn) in dom.find(node, "./bltx:name").into_iter().enumerate() {
            let NodeRef::El(ne) = nn else { continue };
            if let Some(x) = dom.attr(ne, "xdata").filter(|v| truthy(v)) {
                let xv = self.xdata_value(x);
                if self.add_xdata_ref(be, &nf, &xv, Some(i)) {
                    let id = self.new_id();
                    names.add_name(Name { id, xdata: Some(xv), ..Default::default() });
                    continue;
                }
            }
            let n = self.bltx_parsename(dom, ne, key);
            names.add_name(n);
        }
        if dom.attr(node, "morenames").is_some_and(truthy) {
            names.morenames = true;
        }
        be.set_datafield(&nf, Value::Names(names));
    }

    /// `parsename` of the biblatexml driver.
    fn bltx_parsename(&mut self, dom: &Dom, node: usize, _key: &str) -> Name {
        let nps = self.dm.get_constant_value("nameparts");
        let mut name = Name { id: self.new_id(), ..Default::default() };
        for np in &nps {
            let mut part = NamePart { string: None, initial: None };
            if let Some(npn) = el_of(dom.find1(node, &format!("./bltx:namepart[@type='{}']", np))) {
                let subs: Vec<usize> = dom.find(npn, "./bltx:namepart").into_iter().filter_map(|n| el_of(Some(n))).collect();
                if !subs.is_empty() {
                    let parts: Vec<String> = subs.iter().map(|s| dom.text(*s)).collect();
                    let mut inits = Vec::new();
                    for (s, t) in subs.iter().zip(parts.iter()) {
                        match dom.attr(*s, "initial").filter(|v| truthy(v)) {
                            Some(i) => inits.push(i.to_string()),
                            None => inits.extend(utils::gen_initials(std::slice::from_ref(t))),
                        }
                    }
                    part = NamePart { string: Some(utils::join_name_parts(&parts)), initial: Some(inits) };
                } else {
                    let t = dom.text(npn);
                    if truthy(&t) {
                        // biber reads `initial` from the name element here
                        let inits = match dom.attr(node, "initial").filter(|v| truthy(v)) {
                            Some(i) => vec![i.to_string()],
                            None => utils::gen_initials(std::slice::from_ref(&t)),
                        };
                        part = NamePart { string: Some(t), initial: Some(inits) };
                    }
                }
            }
            if let Some(s) = part.string.as_ref().filter(|s| truthy(s)) {
                let l = s.chars().count();
                self.section_mut().set_np_length(np, l);
            }
            if let Some(i) = &part.initial {
                let l = i.join("").chars().count();
                self.section_mut().set_np_length(&format!("{}-i", np), l);
            }
            name.parts.insert(np.clone(), part);
        }
        name.gender = dom.attr(node, "gender").map(str::to_string);
        name.hashid = dom.attr(node, "id").filter(|v| truthy(v)).map(str::to_string);
        let nopts: Vec<(String, Option<String>)> = self.cfg.scopes.scopeopt.get("NAME").map(|m| m.iter().map(|(k, s)| (k.clone(), s.backendin.clone())).collect()).unwrap_or_default();
        for (o, bin) in &nopts {
            if let Some(v) = dom.attr(node, o) {
                for (on, ov) in self.expand_option_input(o, v, bin.as_deref()) {
                    name.options.insert(on, ov);
                }
            }
        }
        name.rawstring = nps.iter().map(|p| name.namepart(p).to_string()).collect::<Vec<_>>().join("");
        name
    }
}

/// The date parts of one end of a biblatexml date.
/// `seasons`: year divisions go in `season` fields (before 2.17).
fn bltx_set_date(be: &mut Entry, dt: &str, end: &str, d: &crate::dates::ParsedDate, seasons: bool) {
    let set = |be: &mut Entry, k: String| be.set_field(&k, Value::Str("1".into()));
    if d.julian {
        set(be, format!("{}{}datejulian", dt, end));
    }
    if d.approximate {
        set(be, format!("{}{}dateapproximate", dt, end));
    }
    if d.uncertain {
        set(be, format!("{}{}dateuncertain", dt, end));
    }
    let sd = |be: &mut Entry, part: &str, v: String| be.set_datafield(&format!("{}{}{}", dt, end, part), Value::Str(v));
    if !d.missing_year {
        sd(be, "year", d.year.to_string());
        be.set_field(&format!("{}{}era", dt, end), Value::Str(d.era().into()));
    }
    if !d.missing_month {
        sd(be, "month", d.month.to_string());
    }
    if !d.missing_day {
        sd(be, "day", d.day.to_string());
    }
    if let Some(yd) = &d.yeardivision {
        be.set_field(&format!("{}{}{}", dt, end, if seasons { "season" } else { "yeardivision" }), Value::Str(yd.clone()));
    }
    if !d.missing_time {
        sd(be, "hour", d.hour.to_string());
        sd(be, "minute", d.minute.to_string());
        sd(be, "second", d.second.to_string());
        if let Some(tz) = &d.timezone {
            sd(be, "timezone", utils::tzformat(tz));
        }
    }
}
