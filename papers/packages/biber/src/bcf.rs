//! Reading the biblatex control file (.bcf) into typed structures, as
//! `Biber::parse_ctrlfile` does with XML::LibXML::Simple.

use std::collections::BTreeMap;
use crate::fxhash::HashMap;

use crate::unicode::nfd;

/// Attributes of an element, by local name.
pub type Attrs = BTreeMap<String, String>;

/// A text value with its attributes (a multivalued option value, a
/// template part, ...).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct XVal {
    pub content: String,
    pub attrs: Attrs,
}

impl XVal {
    pub fn attr(&self, k: &str) -> Option<&str> {
        self.attrs.get(k).map(String::as_str)
    }
}

/// `<option>` in `<options>`
#[derive(Debug, Clone)]
pub struct BcfOption {
    pub key: String,
    pub multivalued: bool,
    /// values sorted by their `order` attribute (single value for singlevalued)
    pub values: Vec<XVal>,
}

#[derive(Debug, Clone)]
pub struct BcfOptions {
    pub component: String,
    pub otype: String,
    pub options: Vec<BcfOption>,
}

/// `<optionscope>` entry
#[derive(Debug, Clone)]
pub struct ScopeOpt {
    pub scope: String,
    pub name: String,
    pub datatype: String,
    pub backendin: Option<String>,
    pub backendout: bool,
}

/// A sourcemap `<maps>` element.
#[derive(Debug, Clone, Default)]
pub struct SourceMaps {
    pub datatype: String,
    pub level: String,
    pub map_overwrite: Option<String>,
    pub maps: Vec<SourceMap>,
}

#[derive(Debug, Clone, Default)]
pub struct SourceMap {
    pub refsection: Option<String>,
    pub map_overwrite: Option<String>,
    pub map_foreach: Option<String>,
    pub per_type: Vec<String>,
    pub per_nottype: Vec<String>,
    pub per_datasource: Vec<String>,
    /// attributes of each `<map_step>`
    pub steps: Vec<Attrs>,
}

/// One part of a label element in a labelalpha template.
#[derive(Debug, Clone)]
pub struct LabelPart {
    pub content: String,
    pub attrs: Attrs,
}

#[derive(Debug, Clone)]
pub struct LabelElement {
    pub order: i64,
    pub parts: Vec<LabelPart>,
}

#[derive(Debug, Clone)]
pub struct LabelAlphaTemplate {
    pub ltype: String,
    pub elements: Vec<LabelElement>,
}

/// labelalphanametemplate part
#[derive(Debug, Clone)]
pub struct LanPart {
    pub namepart: String,
    pub use_: Option<String>,
    pub pre: Option<String>,
    pub substring_compound: Option<String>,
    pub substring_side: Option<String>,
    pub substring_width: Option<String>,
}

/// uniquenametemplate part
#[derive(Debug, Clone)]
pub struct UnPart {
    pub namepart: String,
    pub use_: Option<String>,
    pub disambiguation: Option<String>,
    pub base: Option<String>,
}

/// namehashtemplate part
#[derive(Debug, Clone)]
pub struct NhPart {
    pub namepart: String,
    pub hashscope: String,
}

/// One part of a sorting name key template keypart.
#[derive(Debug, Clone)]
pub struct SnkPart {
    pub ptype: String,
    pub value: String,
    pub use_: Option<String>,
    pub inits: Option<String>,
}

#[derive(Debug, Clone)]
pub struct SortingNameKeyTemplate {
    pub visibility: String,
    pub template: Vec<Vec<SnkPart>>,
}

/// One item of a sort specification: field name and attributes.
#[derive(Debug, Clone)]
pub struct SortItem {
    pub field: String,
    pub attrs: Attrs,
}

/// A `<sort>` element: its options and items.
#[derive(Debug, Clone)]
pub struct SortSpec {
    pub opts: Attrs,
    pub items: Vec<SortItem>,
}

#[derive(Debug, Clone)]
pub struct SortingTemplate {
    pub locale: String,
    pub spec: Vec<SortSpec>,
}

/// `<translit>`
#[derive(Debug, Clone)]
pub struct Translit {
    /// Comma-separated langids the rule is limited to, if any.
    pub langids: Option<String>,
    pub target: String,
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone)]
pub struct InheritField {
    pub source: String,
    pub target: Option<String>,
    pub override_target: Option<String>,
    pub skip: Option<String>,
}

#[derive(Debug, Clone)]
pub struct InheritRule {
    pub type_pairs: Vec<(String, String)>,
    pub fields: Vec<InheritField>,
}

#[derive(Debug, Clone, Default)]
pub struct Inheritance {
    pub inherit_all: Option<String>,
    pub override_target: Option<String>,
    pub ignore: Option<String>,
    /// per-type-pair defaults: (source, target, inherit_all, override_target)
    pub default_pairs: Vec<(String, String, Option<String>, Option<String>)>,
    pub rules: Vec<InheritRule>,
}

#[derive(Debug, Clone)]
pub struct DataListDef {
    pub section: String,
    pub name: Option<String>,
    pub ltype: Option<String>,
    pub sortingtemplatename: String,
    pub sortingnamekeytemplatename: String,
    pub uniquenametemplatename: String,
    pub labelalphanametemplatename: String,
    pub namehashtemplatename: String,
    pub labelprefix: String,
    /// filters: each inner vec is a disjunction (one element for plain filters)
    pub filters: Vec<Vec<(String, String)>>,
}

#[derive(Debug, Clone)]
pub struct CiteKey {
    pub key: String,
    pub order: Option<String>,
    pub intorder: Option<String>,
    pub nocite: bool,
    pub ctype: Option<String>,
    pub members: Option<String>,
}

#[derive(Debug, Clone)]
pub struct SectionDef {
    pub number: String,
    pub citekeys: Vec<CiteKey>,
    pub citekeycounts: Vec<(String, String)>,
}

#[derive(Debug, Clone)]
pub struct DataSourceDef {
    pub section: String,
    pub dtype: String,
    pub datatype: String,
    pub name: String,
    pub encoding: Option<String>,
    pub glob: Option<String>,
}

/// A datafieldset member: a field or a fieldtype/datatype selector.
#[derive(Debug, Clone)]
pub enum DfsMember {
    Field(String),
    Types { fieldtype: Option<String>, datatype: Option<String> },
}

/// The parsed control file.
#[derive(Debug, Clone, Default)]
pub struct ControlFile {
    pub version: String,
    pub bltxversion: String,
    pub optionscopes: Vec<ScopeOpt>,
    pub options: Vec<BcfOptions>,
    pub datafieldsets: Vec<(String, Vec<DfsMember>)>,
    pub sourcemap: Option<Vec<SourceMaps>>,
    pub labelalphanametemplates: Vec<(String, Vec<LanPart>)>,
    pub labelalphatemplates: Vec<LabelAlphaTemplate>,
    pub extradatespec: Vec<Vec<String>>,
    pub inheritance: Option<Inheritance>,
    pub noinit: Option<Vec<String>>,
    pub nolabel: Option<Vec<String>>,
    pub nolabelwidthcount: Option<Vec<String>>,
    pub nosort: Option<Vec<(String, String)>>,
    pub nonamestring: Option<Vec<(String, String)>>,
    pub uniquenametemplates: Vec<(String, Vec<UnPart>)>,
    pub namehashtemplates: Vec<(String, Vec<NhPart>)>,
    pub sortingnamekeytemplates: Vec<(String, SortingNameKeyTemplate)>,
    /// (entrytype, translits)
    pub transliterations: Vec<(String, Vec<Translit>)>,
    pub sortexclusions: Vec<(String, Vec<String>)>,
    pub sortinclusions: Vec<(String, Vec<String>)>,
    /// (type or None, content)
    pub presorts: Vec<(Option<String>, String)>,
    pub sortingtemplates: Vec<(String, Option<String>, Vec<SortSpec>)>,
    pub datamodel: Option<crate::datamodel::DataModelDef>,
    pub bibdata: Vec<DataSourceDef>,
    pub sections: Vec<SectionDef>,
    pub datalists: Vec<DataListDef>,
}

fn attrs_of(n: roxmltree::Node) -> Attrs {
    n.attributes().map(|a| (a.name().to_string(), nfd(a.value()))).collect()
}

fn text_of(n: roxmltree::Node) -> String {
    // XMLin content: concatenated text children
    let mut s = String::new();
    for c in n.children() {
        if c.is_text() {
            s.push_str(c.text().unwrap_or(""));
        }
    }
    nfd(&s)
}

fn kids<'a, 'i>(n: roxmltree::Node<'a, 'i>, name: &'a str) -> impl Iterator<Item = roxmltree::Node<'a, 'i>> + 'a {
    n.children().filter(move |c| c.is_element() && c.tag_name().name() == name)
}

fn kid<'a, 'i>(n: roxmltree::Node<'a, 'i>, name: &'a str) -> Option<roxmltree::Node<'a, 'i>> {
    kids(n, name).next()
}

fn order_of(n: roxmltree::Node) -> f64 {
    n.attribute("order").and_then(|o| o.trim().parse::<f64>().ok()).unwrap_or(0.0)
}

fn sorted_by_order<'a, 'i>(mut v: Vec<roxmltree::Node<'a, 'i>>) -> Vec<roxmltree::Node<'a, 'i>> {
    v.sort_by(|a, b| order_of(*a).partial_cmp(&order_of(*b)).unwrap_or(std::cmp::Ordering::Equal));
    v
}

fn opt_attr(n: roxmltree::Node, k: &str) -> Option<String> {
    n.attribute(k).map(nfd)
}

/// Parse the text of a .bcf. Returns an error message for malformed XML.
pub fn parse(text: &str) -> Result<ControlFile, String> {
    let doc = roxmltree::Document::parse_with_options(text, roxmltree::ParsingOptions { allow_dtd: true, ..Default::default() }).map_err(|e| e.to_string())?;
    let root = doc.root_element();
    let mut cf = ControlFile { version: root.attribute("version").unwrap_or("").to_string(), bltxversion: root.attribute("bltxversion").unwrap_or("").to_string(), ..Default::default() };

    for sc in kids(root, "optionscope") {
        let scope = sc.attribute("type").unwrap_or("").to_string();
        for o in kids(sc, "option") {
            cf.optionscopes.push(ScopeOpt {
                scope: scope.clone(),
                name: text_of(o),
                datatype: o.attribute("datatype").unwrap_or("").to_lowercase(),
                backendin: o.attribute("backendin").map(str::to_string),
                backendout: o.attribute("backendout").is_some_and(|v| v != "0" && !v.is_empty()),
            });
        }
    }

    for os in kids(root, "options") {
        let mut bo = BcfOptions { component: os.attribute("component").unwrap_or("").to_string(), otype: os.attribute("type").unwrap_or("").to_string(), options: Vec::new() };
        for o in kids(os, "option") {
            let key = kid(o, "key").map(text_of).unwrap_or_default();
            let multivalued = o.attribute("type") == Some("multivalued");
            let vals: Vec<_> = kids(o, "value").collect();
            let vals = if multivalued { sorted_by_order(vals) } else { vals };
            let values = vals
                .into_iter()
                .map(|v| {
                    let mut attrs = attrs_of(v);
                    attrs.remove("order");
                    XVal { content: text_of(v), attrs }
                })
                .collect();
            bo.options.push(BcfOption { key, multivalued, values });
        }
        cf.options.push(bo);
    }

    for s in kids(root, "datafieldset") {
        let name = s.attribute("name").unwrap_or("").to_lowercase();
        let mut ms = Vec::new();
        for m in kids(s, "member") {
            if let Some(f) = m.attribute("field") {
                ms.push(DfsMember::Field(f.to_string()));
            } else {
                ms.push(DfsMember::Types { fieldtype: m.attribute("fieldtype").map(str::to_string), datatype: m.attribute("datatype").map(str::to_string) });
            }
        }
        cf.datafieldsets.push((name, ms));
    }

    if let Some(sm) = kid(root, "sourcemap") {
        let mut all = Vec::new();
        for maps in kids(sm, "maps") {
            let mut m = SourceMaps {
                datatype: maps.attribute("datatype").unwrap_or("").to_string(),
                level: maps.attribute("level").unwrap_or("").to_string(),
                map_overwrite: opt_attr(maps, "map_overwrite"),
                maps: Vec::new(),
            };
            for map in kids(maps, "map") {
                m.maps.push(SourceMap {
                    refsection: opt_attr(map, "refsection"),
                    map_overwrite: opt_attr(map, "map_overwrite"),
                    map_foreach: opt_attr(map, "map_foreach"),
                    per_type: kids(map, "per_type").map(text_of).collect(),
                    per_nottype: kids(map, "per_nottype").map(text_of).collect(),
                    per_datasource: kids(map, "per_datasource").map(text_of).collect(),
                    steps: kids(map, "map_step").map(attrs_of).collect(),
                });
            }
            all.push(m);
        }
        cf.sourcemap = Some(all);
    }

    for t in kids(root, "labelalphanametemplate") {
        let parts = sorted_by_order(kids(t, "namepart").collect())
            .into_iter()
            .map(|np| LanPart {
                namepart: text_of(np),
                use_: opt_attr(np, "use"),
                pre: opt_attr(np, "pre"),
                substring_compound: opt_attr(np, "substring_compound"),
                substring_side: opt_attr(np, "substring_side"),
                substring_width: opt_attr(np, "substring_width"),
            })
            .collect();
        cf.labelalphanametemplates.push((t.attribute("name").unwrap_or("").to_string(), parts));
    }

    for t in kids(root, "labelalphatemplate") {
        let mut elements: Vec<LabelElement> = kids(t, "labelelement")
            .map(|le| LabelElement {
                order: le.attribute("order").and_then(|o| o.parse().ok()).unwrap_or(0),
                parts: kids(le, "labelpart").map(|lp| LabelPart { content: text_of(lp), attrs: attrs_of(lp) }).collect(),
            })
            .collect();
        elements.sort_by_key(|e| e.order);
        cf.labelalphatemplates.push(LabelAlphaTemplate { ltype: t.attribute("type").unwrap_or("global").to_string(), elements });
    }

    if let Some(ed) = kid(root, "extradatespec") {
        for scope in kids(ed, "scope") {
            cf.extradatespec.push(sorted_by_order(kids(scope, "field").collect()).into_iter().map(text_of).collect());
        }
    }

    if let Some(inh) = kid(root, "inheritance") {
        let mut i = Inheritance::default();
        if let Some(d) = kid(inh, "defaults") {
            i.inherit_all = opt_attr(d, "inherit_all");
            i.override_target = opt_attr(d, "override_target");
            i.ignore = opt_attr(d, "ignore");
            for tp in kids(d, "type_pair") {
                i.default_pairs.push((
                    tp.attribute("source").unwrap_or("").to_string(),
                    tp.attribute("target").unwrap_or("").to_string(),
                    opt_attr(tp, "inherit_all"),
                    opt_attr(tp, "override_target"),
                ));
            }
        }
        for r in kids(inh, "inherit") {
            i.rules.push(InheritRule {
                type_pairs: kids(r, "type_pair").map(|tp| (tp.attribute("source").unwrap_or("").to_string(), tp.attribute("target").unwrap_or("").to_string())).collect(),
                fields: kids(r, "field")
                    .map(|f| InheritField {
                        source: f.attribute("source").unwrap_or("").to_string(),
                        target: opt_attr(f, "target"),
                        override_target: opt_attr(f, "override_target"),
                        skip: opt_attr(f, "skip"),
                    })
                    .collect(),
            });
        }
        cf.inheritance = Some(i);
    }

    let vlist = |outer: &str, inner: &str| -> Option<Vec<String>> {
        let o = kid(root, outer)?;
        let v: Vec<String> = kids(o, inner).map(|n| n.attribute("value").map(str::to_string).or_else(|| kid(n, "value").map(text_of)).unwrap_or_default()).collect();
        if v.is_empty() { None } else { Some(v) }
    };
    cf.noinit = vlist("noinits", "noinit");
    cf.nolabel = vlist("nolabels", "nolabel");
    cf.nolabelwidthcount = vlist("nolabelwidthcounts", "nolabelwidthcount");
    let fvlist = |outer: &str, inner: &str| -> Option<Vec<(String, String)>> {
        let o = kid(root, outer)?;
        let v: Vec<(String, String)> = kids(o, inner)
            .map(|n| {
                let get = |k: &str| n.attribute(k).map(str::to_string).or_else(|| kid(n, k).map(text_of)).unwrap_or_default();
                (get("field"), get("value"))
            })
            .collect();
        if v.is_empty() { None } else { Some(v) }
    };
    cf.nosort = fvlist("nosorts", "nosort");
    cf.nonamestring = fvlist("nonamestrings", "nonamestring");

    for t in kids(root, "uniquenametemplate") {
        let parts = sorted_by_order(kids(t, "namepart").collect())
            .into_iter()
            .map(|np| UnPart { namepart: text_of(np), use_: opt_attr(np, "use"), disambiguation: opt_attr(np, "disambiguation"), base: opt_attr(np, "base") })
            .collect();
        cf.uniquenametemplates.push((t.attribute("name").unwrap_or("").to_string(), parts));
    }
    for t in kids(root, "namehashtemplate") {
        let parts = sorted_by_order(kids(t, "namepart").collect()).into_iter().map(|np| NhPart { namepart: text_of(np), hashscope: np.attribute("hashscope").unwrap_or("").to_string() }).collect();
        cf.namehashtemplates.push((t.attribute("name").unwrap_or("").to_string(), parts));
    }
    for t in kids(root, "sortingnamekeytemplate") {
        let mut template = Vec::new();
        for kp in sorted_by_order(kids(t, "keypart").collect()) {
            let mut parts = Vec::new();
            for p in sorted_by_order(kids(kp, "part").collect()) {
                let ptype = p.attribute("type").unwrap_or("").to_string();
                if ptype == "namepart" || ptype == "literal" {
                    parts.push(SnkPart {
                        value: text_of(p),
                        use_: if ptype == "namepart" { opt_attr(p, "use") } else { None },
                        inits: if ptype == "namepart" { opt_attr(p, "inits") } else { None },
                        ptype,
                    });
                }
            }
            template.push(parts);
        }
        cf.sortingnamekeytemplates.push((t.attribute("name").unwrap_or("").to_string(), SortingNameKeyTemplate { visibility: t.attribute("visibility").unwrap_or("").to_string(), template }));
    }
    for tr in kids(root, "transliteration") {
        let et = tr.attribute("entrytype").map(str::to_string).or_else(|| kid(tr, "entrytype").map(text_of)).unwrap_or_else(|| "*".to_string());
        let tl = kids(tr, "translit")
            .map(|t| Translit { langids: t.attribute("langids").map(str::to_string), target: t.attribute("target").unwrap_or("").to_string(), from: t.attribute("from").unwrap_or("").to_string(), to: t.attribute("to").unwrap_or("").to_string() })
            .collect();
        cf.transliterations.push((et, tl));
    }
    for s in kids(root, "sortexclusion") {
        cf.sortexclusions.push((s.attribute("type").unwrap_or("").to_string(), kids(s, "exclusion").map(text_of).collect()));
    }
    for s in kids(root, "sortinclusion") {
        cf.sortinclusions.push((s.attribute("type").unwrap_or("").to_string(), kids(s, "inclusion").map(text_of).collect()));
    }
    for p in kids(root, "presort") {
        cf.presorts.push((p.attribute("type").map(str::to_string), text_of(p)));
    }
    for ss in kids(root, "sortingtemplate") {
        let mut spec = Vec::new();
        for s in sorted_by_order(kids(ss, "sort").collect()) {
            let items: Vec<SortItem> = sorted_by_order(kids(s, "sortitem").collect())
                .into_iter()
                .map(|si| {
                    let mut a = attrs_of(si);
                    a.remove("order");
                    a.retain(|k, _| matches!(k.as_str(), "substring_side" | "substring_width" | "pad_width" | "pad_char" | "pad_side" | "literal"));
                    SortItem { field: text_of(si), attrs: a }
                })
                .collect();
            if items.is_empty() {
                continue;
            }
            let mut opts = Attrs::new();
            for k in ["final", "sort_direction", "sortcase", "sortupper", "locale"] {
                if let Some(v) = s.attribute(k) {
                    opts.insert(k.to_string(), v.to_string());
                }
            }
            spec.push(SortSpec { opts, items });
        }
        cf.sortingtemplates.push((ss.attribute("name").unwrap_or("").to_string(), ss.attribute("locale").map(str::to_string), spec));
    }
    if let Some(dm) = kid(root, "datamodel") {
        cf.datamodel = Some(crate::datamodel::DataModelDef::from_xml(dm));
    }
    for bd in kids(root, "bibdata") {
        let section = bd.attribute("section").unwrap_or("0").to_string();
        for ds in kids(bd, "datasource") {
            cf.bibdata.push(DataSourceDef {
                section: section.clone(),
                dtype: ds.attribute("type").unwrap_or("").to_string(),
                datatype: ds.attribute("datatype").unwrap_or("").to_string(),
                // datasource names stay in OS form (not NFD)
                name: ds.children().filter(|c| c.is_text()).map(|c| c.text().unwrap_or("")).collect(),
                encoding: ds.attribute("encoding").map(str::to_string),
                glob: ds.attribute("glob").map(str::to_string),
            });
        }
    }
    for s in kids(root, "section") {
        let mut sd = SectionDef { number: s.attribute("number").unwrap_or("0").to_string(), citekeys: Vec::new(), citekeycounts: Vec::new() };
        for ck in kids(s, "citekey") {
            sd.citekeys.push(CiteKey {
                key: text_of(ck),
                order: ck.attribute("order").map(str::to_string),
                intorder: ck.attribute("intorder").map(str::to_string),
                nocite: ck.attribute("nocite").is_some_and(|v| !v.is_empty() && v != "0"),
                ctype: ck.attribute("type").map(str::to_string),
                members: ck.attribute("members").map(nfd),
            });
        }
        for ck in kids(s, "citekeycount") {
            sd.citekeycounts.push((text_of(ck), ck.attribute("count").unwrap_or("").to_string()));
        }
        cf.sections.push(sd);
    }
    for l in kids(root, "datalist") {
        let mut filters = Vec::new();
        for f in kids(l, "filter") {
            filters.push(vec![(f.attribute("type").unwrap_or("").to_string(), text_of(f))]);
        }
        for fo in kids(l, "filteror") {
            let v: Vec<(String, String)> = kids(fo, "filter").map(|f| (f.attribute("type").unwrap_or("").to_string(), text_of(f))).collect();
            filters.push(v);
        }
        let a = |k: &str| l.attribute(k).map(nfd);
        cf.datalists.push(DataListDef {
            section: l.attribute("section").unwrap_or("0").to_string(),
            name: a("name"),
            ltype: a("type"),
            sortingtemplatename: a("sortingtemplatename").unwrap_or_default(),
            sortingnamekeytemplatename: a("sortingnamekeytemplatename").unwrap_or_default(),
            uniquenametemplatename: a("uniquenametemplatename").unwrap_or_default(),
            labelalphanametemplatename: a("labelalphanametemplatename").unwrap_or_default(),
            namehashtemplatename: a("namehashtemplatename").unwrap_or_default(),
            labelprefix: a("labelprefix").unwrap_or_default(),
            filters,
        });
    }
    Ok(cf)
}

/// A map from option name to scope set, built from `<optionscope>`.
#[derive(Debug, Clone, Default)]
pub struct OptionScopes {
    /// option -> scopes it is valid in
    pub optscope: HashMap<String, Vec<String>>,
    /// scope -> option -> (datatype, backendin, backendout)
    pub scopeopt: HashMap<String, BTreeMap<String, ScopeOpt>>,
    /// option -> datatype
    pub opttype: HashMap<String, String>,
}

impl OptionScopes {
    pub fn has(&self, opt: &str, scope: &str) -> bool {
        self.optscope.get(opt).is_some_and(|v| v.iter().any(|s| s == scope))
    }

    pub fn is_boolean(&self, opt: &str) -> bool {
        self.opttype.get(opt).is_some_and(|t| t == "boolean")
    }
}

/// Whether libxml2 (XML::LibXML's `load_xml`, biber's well-formedness check
/// of the control file) rejects `text` where roxmltree accepts it: a
/// vertical tab or form feed anywhere, a character reference to a
/// surrogate or beyond U+10FFFF, an XML declaration with a version other
/// than `1.x` or a `standalone` other than `yes`/`no`, a processing
/// instruction named `xml` in any case after the start, or a namespace
/// prefix bound to the empty name (`xmlns:p=""`). Everything else roxmltree
/// rejects too. Promise: false for any .bcf biblatex writes in full.
pub fn libxml_rejects(text: &str) -> bool {
    let text = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    if text.contains(['\u{0B}', '\u{0C}']) {
        return true;
    }
    let b = text.as_bytes();
    let mut i = 0;
    while i < b.len() {
        let rest = &text[i..];
        if rest.starts_with("<!--") {
            i += rest.find("-->").map_or(rest.len(), |p| p + 3);
        } else if rest.starts_with("<![CDATA[") {
            i += rest.find("]]>").map_or(rest.len(), |p| p + 3);
        } else if let Some(pi) = rest.strip_prefix("<?") {
            let end = pi.find("?>").unwrap_or(pi.len());
            let body = &pi[..end];
            let target_len = body.find(|c: char| c.is_ascii_whitespace()).unwrap_or(body.len());
            if body[..target_len].eq_ignore_ascii_case("xml") {
                if i != 0 || &body[..target_len] != "xml" || bad_xml_decl(&body[target_len..]) {
                    return true;
                }
            }
            i += 2 + end + 2;
        } else if let Some(r) = rest.strip_prefix("&#") {
            let (digits, radix) = match r.strip_prefix('x') {
                Some(h) => (h, 16),
                None => (r, 10),
            };
            let n = digits.find(';').map(|p| &digits[..p]).unwrap_or("");
            if let Ok(v) = u64::from_str_radix(n, radix) {
                if (0xD800..=0xDFFF).contains(&v) || v > 0x10FFFF {
                    return true;
                }
            } else if !n.is_empty() && n.chars().all(|c| c.is_digit(radix)) {
                return true; // too large for u64
            }
            i += 2;
        } else if rest.starts_with('<') && !rest.starts_with("</") {
            let end = rest.find('>').unwrap_or(rest.len());
            if empty_prefix_binding(&rest[..end]) {
                return true;
            }
            i += end.max(1);
        } else {
            i += rest.chars().next().map_or(1, char::len_utf8);
        }
    }
    false
}

/// Whether the pseudo-attributes of an XML declaration (after `<?xml`) are
/// ones libxml2 refuses: a version not `1.` followed by digits, or a
/// `standalone` other than `yes`/`no`.
fn bad_xml_decl(attrs: &str) -> bool {
    let value = |name: &str| -> Option<&str> {
        let p = attrs.find(name)?;
        let r = attrs[p + name.len()..].trim_start().strip_prefix('=')?.trim_start();
        let q = r.chars().next()?;
        if q != '"' && q != '\'' {
            return None;
        }
        r[1..].find(q).map(|e| &r[1..1 + e])
    };
    if let Some(v) = value("version") {
        if !v.strip_prefix("1.").is_some_and(|d| !d.is_empty() && d.bytes().all(|c| c.is_ascii_digit())) {
            return true;
        }
    }
    if let Some(s) = value("standalone") {
        if s != "yes" && s != "no" {
            return true;
        }
    }
    false
}

/// Whether a start tag's text (from `<` to before `>`) binds a namespace
/// prefix to the empty name, `xmlns:p=""`, which Namespaces in XML 1.0
/// forbids.
fn empty_prefix_binding(tag: &str) -> bool {
    let mut rest = tag;
    while let Some(p) = rest.find("xmlns:") {
        let before = rest[..p].chars().next_back();
        let after = &rest[p + 6..];
        rest = after;
        if !before.is_some_and(|c| c.is_ascii_whitespace()) {
            continue;
        }
        let Some(eq) = after.find('=') else { return false };
        let v = after[eq + 1..].trim_start();
        if v.starts_with("\"\"") || v.starts_with("''") {
            return true;
        }
    }
    false
}
