//! Biber::Entry, Biber::Entry::Names and Biber::Entry::Name.

use std::collections::BTreeMap;
use crate::fxhash::HashMap;

/// Name and name list identifiers. Perl uses random `suniqid` strings; only
/// identity matters, so these are counters.
pub type Id = u32;

/// One part of a name (`family`, `given`, ...).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct NamePart {
    pub string: Option<String>,
    pub initial: Option<Vec<String>>,
}

/// A Biber::Entry::Name.
#[derive(Clone, Debug, Default)]
pub struct Name {
    pub id: Id,
    /// 1-based position in its list.
    pub index: usize,
    pub parts: BTreeMap<String, NamePart>,
    /// Whether braces were stripped from each part.
    pub strip: BTreeMap<String, bool>,
    /// Per-name options (NAME scope) as option -> value.
    pub options: BTreeMap<String, String>,
    pub gender: Option<String>,
    pub hashid: Option<String>,
    /// The per-name hash.
    pub hash: Option<String>,
    /// An XDATA reference standing in for the name.
    pub xdata: Option<String>,
    /// `rawstring`: the part strings joined (in Perl hash order; only the
    /// single-part case of "others" is ever compared).
    pub rawstring: String,
}

impl Name {
    /// `get_namepart`: the part's string, or "" when absent.
    pub fn namepart(&self, np: &str) -> &str {
        self.parts.get(np).and_then(|p| p.string.as_deref()).unwrap_or("")
    }

    /// `get_namepart_initial`: the part's initials, empty when absent.
    pub fn initials(&self, np: &str) -> &[String] {
        self.parts.get(np).and_then(|p| p.initial.as_deref()).unwrap_or(&[])
    }

    /// `was_stripped`.
    pub fn was_stripped(&self, np: &str) -> bool {
        self.strip.get(np).copied().unwrap_or(false)
    }

    /// `get_nameparts`: the names of the parts present (with or without a value).
    pub fn nameparts(&self) -> Vec<String> {
        self.parts.keys().cloned().collect()
    }

    /// A per-name option value.
    pub fn opt(&self, o: &str) -> Option<&str> {
        self.options.get(o).map(String::as_str)
    }

    /// `get_hash_namepart` for a namehash template.
    pub fn hash_namepart(&self, np: &str, nht: &[crate::bcf::NhPart]) -> String {
        let fnp = crate::unicode::fc(np);
        for p in nht {
            if crate::unicode::fc(&p.namepart) == fnp {
                let scope = crate::unicode::fc(&p.hashscope);
                if scope == "init" {
                    return self.initials(np).join("");
                } else if scope == "full" {
                    return self.namepart(np).to_string();
                }
            }
        }
        String::new()
    }
}

/// A Biber::Entry::Names list.
#[derive(Clone, Debug, Default)]
pub struct Names {
    pub id: Id,
    pub ntype: String,
    pub names: Vec<Name>,
    pub morenames: bool,
    /// Per-namelist options (NAMELIST scope).
    pub options: BTreeMap<String, String>,
    pub xdata: Option<String>,
}

impl Names {
    /// `add_name`: append and set the 1-based index.
    pub fn add_name(&mut self, mut n: Name) {
        n.index = self.names.len() + 1;
        self.names.push(n);
    }

    pub fn count(&self) -> usize {
        self.names.len()
    }

    /// `first_n_names`: the first `n` names (all when `n` exceeds the count).
    pub fn first_n(&self, n: usize) -> &[Name] {
        &self.names[..n.min(self.names.len())]
    }

    pub fn opt(&self, o: &str) -> Option<&str> {
        self.options.get(o).map(String::as_str)
    }
}

/// A field value.
#[derive(Clone, Debug)]
pub enum Value {
    Str(String),
    List(Vec<String>),
    Names(Names),
    /// Range field: (start, end) pairs; end None for a single value.
    Range(Vec<(String, Option<String>)>),
}

impl Value {
    /// The scalar string, if this is one.
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Value::Str(s) => Some(s),
            _ => None,
        }
    }

    /// Perl truthiness: "" and "0" are false, lists and objects are true.
    pub fn truthy(&self) -> bool {
        match self {
            Value::Str(s) => !s.is_empty() && s != "0",
            _ => true,
        }
    }

    pub fn as_list(&self) -> Option<&Vec<String>> {
        match self {
            Value::List(l) => Some(l),
            _ => None,
        }
    }

    pub fn as_names(&self) -> Option<&Names> {
        match self {
            Value::Names(n) => Some(n),
            _ => None,
        }
    }
}

/// labeldate information.
#[derive(Clone, Debug, Default)]
pub struct LabelDateField {
    pub year: String,
    pub month: Option<String>,
    pub day: Option<String>,
    pub hour: Option<String>,
    pub minute: Option<String>,
    pub second: Option<String>,
    pub timezone: Option<String>,
    pub pseudodate: bool,
    pub source: String,
}

#[derive(Clone, Debug)]
pub enum LabelDateInfo {
    Field(LabelDateField),
    Str(String),
}

/// An XDATA reference.
#[derive(Clone, Debug)]
pub struct XDataRef {
    pub reffield: String,
    pub refposition: usize,
    pub xdataentries: Vec<String>,
    pub xdatafield: Option<String>,
    pub xdataposition: String,
    pub resolved: bool,
}

/// A Biber::Entry.
#[derive(Clone, Debug, Default)]
pub struct Entry {
    pub datafields: HashMap<String, Value>,
    pub derived: HashMap<String, Value>,
    pub labelname_info: Option<String>,
    pub labelnamefh_info: Option<String>,
    pub labeltitle_info: Option<String>,
    pub labeldate_info: Option<LabelDateInfo>,
    pub xdatarefs: Vec<XDataRef>,
    /// Set once `resolve_xdata` has run for this entry.
    pub xdata_resolved: bool,
    pub warnings: Vec<String>,
    pub rawdata: String,
}

impl Entry {
    /// `get_field`: data fields first, then derived ones.
    pub fn get(&self, k: &str) -> Option<&Value> {
        self.datafields.get(k).or_else(|| self.derived.get(k))
    }

    /// The field as a string ("" when absent or not a string).
    pub fn get_str(&self, k: &str) -> &str {
        self.get(k).and_then(Value::as_str).unwrap_or("")
    }

    /// Perl truthiness of `get_field`.
    pub fn truthy(&self, k: &str) -> bool {
        self.get(k).is_some_and(Value::truthy)
    }

    pub fn get_names(&self, k: &str) -> Option<&Names> {
        self.get(k).and_then(Value::as_names)
    }

    pub fn get_list(&self, k: &str) -> Option<&Vec<String>> {
        self.get(k).and_then(Value::as_list)
    }

    /// `set_field` (derived).
    pub fn set_field(&mut self, k: &str, v: Value) {
        self.derived.insert(k.to_string(), v);
    }

    /// `set_datafield`.
    pub fn set_datafield(&mut self, k: &str, v: Value) {
        self.datafields.insert(k.to_string(), v);
    }

    pub fn get_datafield(&self, k: &str) -> Option<&Value> {
        self.datafields.get(k)
    }

    /// `del_field`.
    pub fn del_field(&mut self, k: &str) {
        self.datafields.remove(k);
        self.derived.remove(k);
    }

    /// `field_exists`.
    pub fn exists(&self, k: &str) -> bool {
        self.datafields.contains_key(k) || self.derived.contains_key(k)
    }

    pub fn citekey(&self) -> &str {
        self.get_str("citekey")
    }

    pub fn entrytype(&self) -> &str {
        self.get_str("entrytype")
    }

    /// `datafields`: sorted data field names.
    pub fn datafield_names(&self) -> Vec<String> {
        let mut v: Vec<String> = self.datafields.keys().cloned().collect();
        v.sort();
        v
    }

    /// `has_keyword`.
    pub fn has_keyword(&self, kw: &str) -> bool {
        self.datafields.get("keywords").and_then(Value::as_list).is_some_and(|l| l.iter().any(|k| k == kw))
    }
}
