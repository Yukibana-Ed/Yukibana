//! The biblatex data model (Biber::DataModel): field and entry type
//! definitions from the .bcf, with the helper field lists biber derives.

use std::collections::{HashMap, HashSet};

use crate::unicode::fc;

#[derive(Debug, Clone)]
pub struct FieldDef {
    pub name: String,
    pub fieldtype: String,
    pub datatype: String,
    pub format: Option<String>,
    pub nullok: bool,
    pub skip_output: bool,
}

#[derive(Debug, Clone)]
pub struct EntryFieldsDef {
    pub entrytypes: Option<Vec<String>>,
    pub fields: Vec<String>,
}

#[derive(Debug, Clone)]
pub enum Mandatory {
    Field(String),
    Or(Vec<String>),
    Xor(Vec<String>),
}

#[derive(Debug, Clone)]
pub struct ConditionalDef {
    pub antecedent_quant: String,
    pub antecedent: Vec<String>,
    pub consequent_quant: String,
    pub consequent: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct DataConstraintDef {
    pub fields: Vec<String>,
    pub datatype: Option<String>,
    pub rangemin: Option<String>,
    pub rangemax: Option<String>,
    pub pattern: Option<String>,
}

#[derive(Debug, Clone)]
pub enum ConstraintDef {
    Mandatory(Vec<Mandatory>),
    Conditional(ConditionalDef),
    Data(DataConstraintDef),
}

#[derive(Debug, Clone)]
pub struct ConstraintsDef {
    pub entrytypes: Option<Vec<String>>,
    pub constraints: Vec<ConstraintDef>,
}

/// The raw data model as given in a .bcf or config file.
#[derive(Debug, Clone, Default)]
pub struct DataModelDef {
    pub constants: Vec<(String, String, String)>, // name, type, value
    pub entrytypes: Vec<(String, bool)>,          // name, skip_output
    pub fields: Vec<FieldDef>,
    pub entryfields: Vec<EntryFieldsDef>,
    pub multiscriptfields: Vec<String>,
    pub constraints: Vec<ConstraintsDef>,
}

fn kids<'a, 'i>(n: roxmltree::Node<'a, 'i>, name: &'a str) -> impl Iterator<Item = roxmltree::Node<'a, 'i>> + 'a {
    n.children().filter(move |c| c.is_element() && c.tag_name().name() == name)
}

fn txt(n: roxmltree::Node) -> String {
    n.children().filter(|c| c.is_text()).map(|c| c.text().unwrap_or("")).collect()
}

fn truthy(v: Option<&str>) -> bool {
    v.is_some_and(|v| !v.is_empty() && v != "0" && v != "false")
}

impl DataModelDef {
    /// Read a `<datamodel>` element.
    pub fn from_xml(dm: roxmltree::Node) -> Self {
        let mut d = DataModelDef::default();
        for cs in kids(dm, "constants") {
            for c in kids(cs, "constant") {
                d.constants.push((c.attribute("name").unwrap_or("").to_string(), c.attribute("type").unwrap_or("").to_string(), txt(c)));
            }
        }
        for es in kids(dm, "entrytypes") {
            for e in kids(es, "entrytype") {
                d.entrytypes.push((txt(e), truthy(e.attribute("skip_output"))));
            }
        }
        for fs in kids(dm, "fields") {
            for f in kids(fs, "field") {
                d.fields.push(FieldDef {
                    name: txt(f),
                    fieldtype: f.attribute("fieldtype").unwrap_or("").to_string(),
                    datatype: f.attribute("datatype").unwrap_or("").to_string(),
                    format: f.attribute("format").filter(|s| !s.is_empty()).map(str::to_string),
                    nullok: truthy(f.attribute("nullok")),
                    skip_output: truthy(f.attribute("skip_output")),
                });
            }
        }
        for ef in kids(dm, "entryfields") {
            let ets: Vec<String> = kids(ef, "entrytype").map(txt).collect();
            d.entryfields.push(EntryFieldsDef { entrytypes: if ets.is_empty() { None } else { Some(ets) }, fields: kids(ef, "field").map(txt).collect() });
        }
        for ms in kids(dm, "multiscriptfields") {
            for f in kids(ms, "field") {
                d.multiscriptfields.push(txt(f));
            }
        }
        for cs in kids(dm, "constraints") {
            let ets: Vec<String> = kids(cs, "entrytype").map(txt).collect();
            let mut constraints = Vec::new();
            for c in kids(cs, "constraint") {
                match c.attribute("type").unwrap_or("") {
                    "mandatory" => {
                        let mut m = Vec::new();
                        for f in kids(c, "field") {
                            m.push(Mandatory::Field(txt(f)));
                        }
                        for x in kids(c, "fieldxor") {
                            m.push(Mandatory::Xor(kids(x, "field").map(txt).collect()));
                        }
                        for o in kids(c, "fieldor") {
                            m.push(Mandatory::Or(kids(o, "field").map(txt).collect()));
                        }
                        constraints.push(ConstraintDef::Mandatory(m));
                    }
                    "conditional" => {
                        let a = kids(c, "antecedent").next();
                        let q = kids(c, "consequent").next();
                        constraints.push(ConstraintDef::Conditional(ConditionalDef {
                            antecedent_quant: a.and_then(|a| a.attribute("quant")).unwrap_or("").to_string(),
                            antecedent: a.map(|a| kids(a, "field").map(txt).collect()).unwrap_or_default(),
                            consequent_quant: q.and_then(|a| a.attribute("quant")).unwrap_or("").to_string(),
                            consequent: q.map(|a| kids(a, "field").map(txt).collect()).unwrap_or_default(),
                        }));
                    }
                    "data" => constraints.push(ConstraintDef::Data(DataConstraintDef {
                        fields: kids(c, "field").map(txt).collect(),
                        datatype: c.attribute("datatype").map(str::to_string),
                        rangemin: c.attribute("rangemin").map(str::to_string),
                        rangemax: c.attribute("rangemax").map(str::to_string),
                        pattern: c.attribute("pattern").map(str::to_string),
                    })),
                    _ => {}
                }
            }
            d.constraints.push(ConstraintsDef { entrytypes: if ets.is_empty() { None } else { Some(ets) }, constraints });
        }
        d
    }

    /// Merge a user (config file) data model into this one, as
    /// `Biber::DataModel::new` does when `no_default_datamodel` is off.
    pub fn merge(&mut self, udm: &DataModelDef) {
        for uc in &udm.constants {
            if let Some(i) = self.constants.iter().position(|c| fc(&c.0) == fc(&uc.0)) {
                self.constants[i] = uc.clone();
            } else {
                self.constants.push(uc.clone());
            }
        }
        self.constraints.extend(udm.constraints.iter().cloned());
        for uef in &udm.entryfields {
            if let Some(et) = &uef.entrytypes {
                if let Some(i) = self.entryfields.iter().position(|e| e.entrytypes.as_ref().and_then(|v| v.first()).is_some_and(|t| fc(t) == fc(&et[0]))) {
                    self.entryfields[i].fields.extend(uef.fields.iter().cloned());
                } else {
                    self.entryfields.push(uef.clone());
                }
            } else if let Some(i) = self.entryfields.iter().position(|e| e.entrytypes.is_none()) {
                self.entryfields[i].fields.extend(uef.fields.iter().cloned());
            }
        }
        self.entrytypes.extend(udm.entrytypes.iter().cloned());
        for f in &udm.fields {
            if let Some(i) = self.fields.iter().position(|x| fc(&x.name) == fc(&f.name)) {
                self.fields[i] = f.clone();
            } else {
                self.fields.push(f.clone());
            }
        }
        self.multiscriptfields.extend(udm.multiscriptfields.iter().cloned());
    }
}

#[derive(Debug, Clone)]
pub struct FieldInfo {
    pub fieldtype: String,
    pub datatype: String,
    pub format: String,
    pub nullok: bool,
    pub skipout: bool,
}

#[derive(Debug, Clone, Default)]
pub struct EntryTypeInfo {
    pub skipout: bool,
    pub legal_fields: HashSet<String>,
    pub mandatory: Vec<Mandatory>,
    pub conditional: Vec<ConditionalDef>,
    pub data: Vec<DataConstraintDef>,
}

/// The helper field lists, each sorted as Perl's `sort` (byte order).
#[derive(Debug, Clone, Default)]
pub struct Helpers {
    pub namelistsall: Vec<String>,
    pub namelists: Vec<String>,
    pub lists: Vec<String>,
    pub fields: Vec<String>,
    pub datefields: Vec<String>,
    pub dateparts: Vec<String>,
    pub xsv: Vec<String>,
    pub ranges: Vec<String>,
    pub uris: Vec<String>,
    pub urils: Vec<String>,
    pub verbs: Vec<String>,
    pub vfields: Vec<String>,
    pub vlists: Vec<String>,
    pub integers: Vec<String>,
}

/// The resolved data model.
#[derive(Debug, Clone, Default)]
pub struct DataModel {
    pub foldtoorig: HashMap<String, String>,
    pub fields: HashMap<String, FieldInfo>,
    /// field names in definition order per (fieldtype, datatype, format|'*')
    bytype: HashMap<(String, String, String), Vec<String>>,
    byfieldtype: HashMap<String, Vec<String>>,
    bydatatype: HashMap<String, Vec<String>>,
    byformat: HashMap<String, Vec<String>>,
    pub multiscript: HashSet<String>,
    pub constants: HashMap<String, (String, String)>,
    pub entrytypes: HashMap<String, EntryTypeInfo>,
    pub helpers: Helpers,
    integer_set: HashSet<String>,
    /// annotation markers (quotemeta'd in Perl; literal here)
    ann_marker: String,
    named_ann_marker: String,
}

fn sorted(mut v: Vec<String>) -> Vec<String> {
    v.sort();
    v
}

impl DataModel {
    /// Build the data model from the .bcf model and an optional config-file
    /// model (merged in unless `no_default` is set, when it replaces it).
    pub fn new(bcf: &DataModelDef, user: Option<&DataModelDef>, no_default: bool, ann_marker: &str, named_ann_marker: &str) -> Result<Self, String> {
        let mut dm = bcf.clone();
        if no_default {
            if let Some(u) = user {
                dm = u.clone();
            }
        } else if let Some(u) = user {
            dm.merge(u);
        }
        let mut s = DataModel { ann_marker: ann_marker.to_string(), named_ann_marker: named_ann_marker.to_string(), ..Default::default() };
        for et in dm.entrytypes.iter_mut() {
            s.foldtoorig.insert(fc(&et.0), et.0.clone());
            et.0 = fc(&et.0);
        }
        for f in dm.fields.iter_mut() {
            s.foldtoorig.insert(fc(&f.name), f.name.clone());
            f.name = fc(&f.name);
        }
        for f in &dm.fields {
            if f.datatype == "date" && !f.name.ends_with("date") {
                return Err(format!("Fatal datamodel error: date field '{}' must end with string 'date'", f.name));
            }
        }
        for f in &dm.multiscriptfields {
            s.multiscript.insert(f.clone());
        }
        for f in &dm.fields {
            if let Some(prev) = s.fields.remove(&f.name) {
                let rm = |v: &mut Vec<String>| v.retain(|x| x != &f.name);
                if f.format.is_some() {
                    if let Some(v) = s.bytype.get_mut(&(prev.fieldtype.clone(), prev.datatype.clone(), prev.format.clone())) {
                        rm(v);
                    }
                }
                if let Some(v) = s.bytype.get_mut(&(prev.fieldtype.clone(), prev.datatype.clone(), "*".to_string())) {
                    rm(v);
                }
                if let Some(v) = s.byfieldtype.get_mut(&prev.fieldtype) {
                    rm(v);
                }
                if let Some(v) = s.bydatatype.get_mut(&prev.datatype) {
                    rm(v);
                }
                if let Some(v) = s.byformat.get_mut(&prev.format) {
                    rm(v);
                }
            }
            let format = f.format.clone().unwrap_or_else(|| "default".to_string());
            s.fields.insert(f.name.clone(), FieldInfo { fieldtype: f.fieldtype.clone(), datatype: f.datatype.clone(), format: format.clone(), nullok: f.nullok, skipout: f.skip_output });
            if let Some(fm) = &f.format {
                s.bytype.entry((f.fieldtype.clone(), f.datatype.clone(), fm.clone())).or_default().push(f.name.clone());
            }
            s.bytype.entry((f.fieldtype.clone(), f.datatype.clone(), "*".to_string())).or_default().push(f.name.clone());
            s.byfieldtype.entry(f.fieldtype.clone()).or_default().push(f.name.clone());
            s.bydatatype.entry(f.datatype.clone()).or_default().push(f.name.clone());
            s.byformat.entry(format).or_default().push(f.name.clone());
        }
        for (n, t, v) in &dm.constants {
            s.constants.insert(n.clone(), (t.clone(), v.clone()));
        }
        for (es, skip) in &dm.entrytypes {
            let info = s.entrytypes.entry(es.clone()).or_default();
            if *skip {
                info.skipout = true;
            }
            for ef in &dm.entryfields {
                if ef.entrytypes.as_ref().is_none_or(|v| v.iter().any(|t| t == es)) {
                    for f in &ef.fields {
                        info.legal_fields.insert(f.clone());
                    }
                }
            }
            for cd in &dm.constraints {
                if cd.entrytypes.as_ref().is_none_or(|v| v.iter().any(|t| t == es)) {
                    for c in &cd.constraints {
                        match c {
                            ConstraintDef::Mandatory(ms) => {
                                for m in ms {
                                    if let Mandatory::Field(f) = m {
                                        if !info.mandatory.iter().any(|x| matches!(x, Mandatory::Field(g) if g == f)) {
                                            info.mandatory.push(m.clone());
                                        }
                                    }
                                }
                                for m in ms {
                                    if matches!(m, Mandatory::Xor(_)) {
                                        info.mandatory.push(m.clone());
                                    }
                                }
                                for m in ms {
                                    if matches!(m, Mandatory::Or(_)) {
                                        info.mandatory.push(m.clone());
                                    }
                                }
                            }
                            ConstraintDef::Conditional(c) => info.conditional.push(c.clone()),
                            ConstraintDef::Data(d) => info.data.push(d.clone()),
                        }
                    }
                }
            }
        }
        let tl = |s: &DataModel, ft: &str, dt: &str| s.get_fields_of_type(ft, &[dt], None);
        let namelistsall = tl(&s, "list", "name");
        let namelists = sorted(namelistsall.iter().filter(|f| !s.field_is_skipout(f)).cloned().collect());
        let lists = sorted(
            s.get_fields_of_fieldtype("list")
                .into_iter()
                .filter(|f| !s.field_is_datatype("name", f) && !s.field_is_skipout(f) && !s.field_is_datatype("verbatim", f) && !s.field_is_datatype("uri", f))
                .collect(),
        );
        let fields = sorted(
            s.get_fields_of_type("field", &["entrykey", "key", "integer", "datepart", "literal", "code"], None)
                .into_iter()
                .filter(|f| !s.field_is_skipout(f) && s.get_fieldformat(f) != Some("xsv"))
                .collect(),
        );
        let datefields = tl(&s, "field", "date");
        let dateparts = tl(&s, "field", "datepart");
        let xsv = sorted(s.get_fields_of_fieldformat("xsv").into_iter().filter(|f| !s.field_is_skipout(f)).collect());
        let ranges = sorted(s.get_fields_of_datatype(&["range"]).into_iter().filter(|f| !s.field_is_skipout(f)).collect());
        let uris = sorted(tl(&s, "field", "uri").into_iter().filter(|f| !s.field_is_skipout(f)).collect());
        let urils = sorted(tl(&s, "list", "uri").into_iter().filter(|f| !s.field_is_skipout(f)).collect());
        let verbs = sorted(s.get_fields_of_datatype(&["verbatim", "uri"]).into_iter().filter(|f| !s.field_is_skipout(f)).collect());
        let vfields = sorted(s.get_fields_of_type("field", &["verbatim", "uri"], None).into_iter().filter(|f| !s.field_is_skipout(f)).collect());
        let vlists = sorted(s.get_fields_of_type("list", &["verbatim", "uri"], None).into_iter().filter(|f| !s.field_is_skipout(f)).collect());
        let integers = s.get_fields_of_datatype(&["datepart", "integer"]);
        s.integer_set = integers.iter().cloned().collect();
        s.helpers = Helpers { namelistsall, namelists, lists, fields, datefields, dateparts, xsv, ranges, uris, urils, verbs, vfields, vlists, integers };
        Ok(s)
    }

    pub fn get_outcase(&self, s: &str) -> Option<&str> {
        self.foldtoorig.get(s).map(String::as_str)
    }

    /// Values of a list constant (split on commas) or a string constant.
    pub fn get_constant_value(&self, name: &str) -> Vec<String> {
        match self.constants.get(name) {
            Some((t, v)) if t == "list" => v.split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect(),
            Some((t, v)) if t == "string" => vec![v.clone()],
            _ => Vec::new(),
        }
    }

    /// Is this a datamodel field (allowing annotation meta markers)?
    pub fn is_field(&self, field: &str) -> bool {
        if !self.ann_marker.is_empty() {
            if let Some(pos) = field.find(&self.ann_marker) {
                if pos > 0 {
                    let base = &field[..pos];
                    let rest = &field[pos + self.ann_marker.len()..];
                    if rest.is_empty() || (rest.starts_with(&self.named_ann_marker) && rest.len() > self.named_ann_marker.len()) {
                        return self.fields.contains_key(base);
                    }
                }
            }
        }
        self.fields.contains_key(field)
    }

    pub fn is_entrytype(&self, t: &str) -> bool {
        self.entrytypes.contains_key(t)
    }

    pub fn is_field_for_entrytype(&self, t: &str, f: &str) -> bool {
        self.entrytypes.get(t).is_some_and(|i| i.legal_fields.contains(f))
    }

    pub fn entrytype_is_skipout(&self, t: &str) -> bool {
        self.entrytypes.get(t).is_some_and(|i| i.skipout)
    }

    pub fn get_fields_of_fieldtype(&self, ft: &str) -> Vec<String> {
        sorted(self.byfieldtype.get(ft).cloned().unwrap_or_default())
    }

    pub fn get_fields_of_fieldformat(&self, f: &str) -> Vec<String> {
        sorted(self.byformat.get(f).cloned().unwrap_or_default())
    }

    pub fn get_fields_of_datatype(&self, dts: &[&str]) -> Vec<String> {
        let mut v = Vec::new();
        for dt in dts {
            if let Some(fs) = self.bydatatype.get(*dt) {
                v.extend(fs.iter().cloned());
            }
        }
        sorted(v)
    }

    pub fn get_fields_of_type(&self, ft: &str, dts: &[&str], format: Option<&str>) -> Vec<String> {
        let fmt = format.unwrap_or("*").to_string();
        let mut v = Vec::new();
        for dt in dts {
            if let Some(fs) = self.bytype.get(&(ft.to_string(), dt.to_string(), fmt.clone())) {
                v.extend(fs.iter().cloned());
            }
        }
        sorted(v)
    }

    pub fn get_fieldtype(&self, f: &str) -> Option<&str> {
        self.fields.get(f).map(|i| i.fieldtype.as_str())
    }

    pub fn get_datatype(&self, f: &str) -> Option<&str> {
        self.fields.get(f).map(|i| i.datatype.as_str())
    }

    pub fn get_fieldformat(&self, f: &str) -> Option<&str> {
        self.fields.get(f).map(|i| i.format.as_str())
    }

    pub fn field_is_fieldtype(&self, ft: &str, f: &str) -> bool {
        self.get_fieldtype(f) == Some(ft)
    }

    pub fn field_is_datatype(&self, dt: &str, f: &str) -> bool {
        self.get_datatype(f) == Some(dt)
    }

    pub fn field_is_type(&self, ft: &str, dt: &str, f: &str) -> bool {
        self.fields.get(f).is_some_and(|i| i.fieldtype == ft && i.datatype == dt)
    }

    pub fn field_is_nullok(&self, f: &str) -> bool {
        self.fields.get(f).is_some_and(|i| i.nullok)
    }

    pub fn field_is_skipout(&self, f: &str) -> bool {
        self.fields.get(f).is_some_and(|i| i.skipout)
    }

    pub fn is_multiscript(&self, f: &str) -> bool {
        self.multiscript.contains(f)
    }

    /// The sort data schema of a field: integer or string comparison.
    pub fn sort_is_int(&self, f: &str) -> bool {
        matches!(f, "intciteorder" | "citeorder" | "citecount" | "labelyear" | "labelmonth" | "labelday") || self.integer_set.contains(f)
    }
}
