//! Biber::Section (a refsection: its keys, entries and caches) and
//! Biber::DataList (a sorted, filtered list of a section with the state
//! computed per list: uniqueness, hashes, extra* counters, sort data).

use std::collections::BTreeMap;
use crate::fxhash::{HashMap, HashSet};

use crate::bcf::DataSourceDef;
use crate::entry::{Entry, Id};

/// A Biber::Section.
#[derive(Debug, Default)]
pub struct Section {
    pub number: String,
    pub bibentries: HashMap<String, Entry>,
    pub namepartlengths: HashMap<String, usize>,
    pub keytorelclone: HashMap<String, String>,
    pub relclonetokey: HashMap<String, String>,
    pub relkeys: HashSet<String>,
    pub allkeys: bool,
    pub allkeys_nocite: bool,
    citekeys: Vec<String>,
    citekeys_h: HashSet<String>,
    orig_order_citekeys: Vec<String>,
    pub everykey: HashSet<String>,
    everykey_lc: HashMap<String, String>,
    pub keytods: HashMap<String, String>,
    pub undef_citekeys: Vec<String>,
    cite_citekeys: HashSet<String>,
    nocite_citekeys: HashSet<String>,
    /// alias -> real key. Perl outputs `\keyalias` sorted, so order is free.
    pub citekey_alias: BTreeMap<String, String>,
    pub seenkeys: HashMap<String, i64>,
    pub citecount: HashMap<String, String>,
    /// Dynamic set key -> members, in definition order.
    pub dynamic_sets: Vec<(String, Vec<String>)>,
    /// Set parent -> children and child -> parents, in insertion order
    /// (Perl hash order; see ARCHITECTURE.md).
    pub set_pc: Vec<(String, Vec<String>)>,
    pub set_cp: Vec<(String, Vec<String>)>,
    pub datasources: Option<Vec<DataSourceDef>>,
    /// labelalpha substring caches (`labelcache_v`, `labelcache_l`).
    pub labelcache_v: HashMap<String, std::rc::Rc<crate::labelalpha::VCache>>,
    pub labelcache_l: HashMap<String, std::rc::Rc<crate::labelalpha::LCache>>,
}

impl Section {
    /// A new, empty section numbered `number`.
    pub fn new(number: &str) -> Self {
        Section { number: number.to_string(), ..Default::default() }
    }

    /// `get_citecount`: the count, or -1 when unset or zero.
    pub fn get_citecount(&self, key: &str) -> i64 {
        let v = self.citecount.get(key).map(|s| crate::utils::perl_num(s) as i64).unwrap_or(0);
        if v == 0 { -1 } else { v }
    }

    pub fn reset_caches(&mut self) {
        self.labelcache_l.clear();
        self.labelcache_v.clear();
    }

    /// `set_np_length`: keep the maximum length seen for a name part.
    pub fn set_np_length(&mut self, np: &str, len: usize) {
        let e = self.namepartlengths.entry(np.to_string()).or_insert(0);
        if len > *e {
            *e = len;
        }
    }

    pub fn get_np_length(&self, np: &str) -> usize {
        self.namepartlengths.get(np).copied().unwrap_or(0)
    }

    fn push_rel(v: &mut Vec<(String, Vec<String>)>, a: &str, b: &str) {
        if let Some((_, l)) = v.iter_mut().find(|(k, _)| k == a) {
            if !l.iter().any(|x| x == b) {
                l.push(b.to_string());
            }
        } else {
            v.push((a.to_string(), vec![b.to_string()]));
        }
    }

    pub fn set_set_pc(&mut self, parent: &str, child: &str) {
        Self::push_rel(&mut self.set_pc, parent, child);
    }

    pub fn set_set_cp(&mut self, child: &str, parent: &str) {
        Self::push_rel(&mut self.set_cp, child, parent);
    }

    pub fn get_set_children(&self, parent: &str) -> Vec<String> {
        self.set_pc.iter().find(|(k, _)| k == parent).map(|(_, v)| v.clone()).unwrap_or_default()
    }

    pub fn get_set_parents(&self, child: &str) -> Vec<String> {
        self.set_cp.iter().find(|(k, _)| k == child).map(|(_, v)| v.clone()).unwrap_or_default()
    }

    /// `has_badcasekey`: a differently cased key seen before, if any.
    pub fn has_badcasekey(&self, key: &str) -> Option<String> {
        let c = self.everykey_lc.get(&crate::unicode::lc(key))?;
        if c != key { Some(c.clone()) } else { None }
    }

    pub fn is_specificcitekey(&self, key: &str) -> bool {
        self.cite_citekeys.contains(key) || self.nocite_citekeys.contains(key)
    }

    pub fn add_cite(&mut self, key: &str) {
        self.cite_citekeys.insert(key.to_string());
    }

    pub fn is_cite(&self, key: &str) -> bool {
        self.cite_citekeys.contains(key)
    }

    pub fn add_nocite(&mut self, key: &str) {
        self.nocite_citekeys.insert(key.to_string());
    }

    pub fn is_nocite(&self, key: &str) -> bool {
        self.nocite_citekeys.contains(key)
    }

    pub fn add_everykey(&mut self, key: &str) {
        self.everykey.insert(key.to_string());
        self.everykey_lc.insert(crate::unicode::lc(key), key.to_string());
    }

    /// `bibentry`: the entry for a key or the key it aliases.
    pub fn bibentry(&self, key: &str) -> Option<&Entry> {
        match self.citekey_alias.get(key) {
            Some(r) => self.bibentries.get(r),
            None => self.bibentries.get(key),
        }
    }

    pub fn bibentry_mut(&mut self, key: &str) -> Option<&mut Entry> {
        let k = self.citekey_alias.get(key).cloned().unwrap_or_else(|| key.to_string());
        self.bibentries.get_mut(&k)
    }

    pub fn get_citekeys(&self) -> &[String] {
        &self.citekeys
    }

    pub fn set_citekeys(&mut self, keys: Vec<String>) {
        for k in &keys {
            self.citekeys_h.insert(k.clone());
        }
        self.citekeys = keys;
    }

    pub fn get_orig_order_citekeys(&self) -> &[String] {
        &self.orig_order_citekeys
    }

    /// `get_static_citekeys`: the citekeys without dynamic set keys.
    pub fn get_static_citekeys(&self) -> Vec<String> {
        self.citekeys.iter().filter(|k| !self.is_dynamic_set(k)).cloned().collect()
    }

    pub fn has_cited_citekey(&self, key: &str) -> bool {
        self.citekeys_h.contains(key)
    }

    pub fn add_undef_citekey(&mut self, key: &str) {
        self.undef_citekeys.push(key.to_string());
    }

    /// `has_citekey`, through aliases.
    pub fn has_citekey(&self, key: &str) -> bool {
        let k = self.citekey_alias.get(key).filter(|s| !s.is_empty()).map(String::as_str).unwrap_or(key);
        self.citekeys_h.contains(k)
    }

    pub fn del_citekey(&mut self, key: &str) {
        if !self.has_citekey(key) {
            return;
        }
        self.citekeys.retain(|k| k != key);
        self.orig_order_citekeys.retain(|k| k != key);
        self.citekeys_h.remove(key);
    }

    pub fn del_citekeys(&mut self) {
        self.citekeys.clear();
        self.citekeys_h.clear();
        self.orig_order_citekeys.clear();
    }

    /// `add_citekeys`: append keys not already present.
    pub fn add_citekeys(&mut self, keys: &[String]) {
        for k in keys {
            if self.has_citekey(k) {
                continue;
            }
            self.citekeys_h.insert(k.clone());
            self.citekeys.push(k.clone());
            self.orig_order_citekeys.push(k.clone());
        }
    }

    pub fn is_dynamic_set(&self, k: &str) -> bool {
        self.dynamic_sets.iter().any(|(d, _)| d == k)
    }

    pub fn set_dynamic_set(&mut self, k: &str, members: Vec<String>) {
        if let Some(e) = self.dynamic_sets.iter_mut().find(|(d, _)| d == k) {
            e.1 = members;
        } else {
            self.dynamic_sets.push((k.to_string(), members));
        }
    }

    pub fn get_dynamic_set(&self, k: &str) -> Vec<String> {
        self.dynamic_sets.iter().find(|(d, _)| d == k).map(|(_, m)| m.clone()).unwrap_or_default()
    }

    pub fn dynamic_set_keys(&self) -> Vec<String> {
        self.dynamic_sets.iter().map(|(k, _)| k.clone()).collect()
    }
}

/// A name disambiguation schema element: `('base', [parts])` or
/// `(namepart, 'init'|'full'|'fullonly')`.
#[derive(Clone, Debug, PartialEq)]
pub enum Dis {
    Base(Vec<String>),
    Part(String, String),
}

impl Dis {
    pub fn is_base(&self) -> bool {
        matches!(self, Dis::Base(_))
    }

    /// The first element (`base` or the name part).
    pub fn first(&self) -> &str {
        match self {
            Dis::Base(_) => "base",
            Dis::Part(p, _) => p,
        }
    }

    /// The second element as a string ('' for base).
    pub fn second(&self) -> &str {
        match self {
            Dis::Base(_) => "",
            Dis::Part(_, l) => l,
        }
    }
}

/// Per-name list state (`$state->{namelistdata}{nlid}{nid}`).
#[derive(Clone, Debug, Default)]
pub struct NameData {
    pub namestring: String,
    pub namestrings: Vec<String>,
    pub basenamestring: Option<String>,
    pub basenamestringparts: Vec<String>,
    pub namedisschema: Vec<Dis>,
    pub hash: Option<String>,
    pub unmininfo: Option<String>,
    pub un: Option<Dis>,
    pub unall: Option<Dis>,
    pub unparts: HashMap<String, i64>,
}

/// Per-name-list state.
#[derive(Clone, Debug, Default)]
pub struct NameListData {
    pub names: HashMap<Id, NameData>,
    pub ul: Option<usize>,
    pub viscite: usize,
    pub visbib: usize,
    pub vissort: usize,
    pub visalpha: usize,
}

/// Per-entry list fields (`$state->{fields}{key}`).
#[derive(Clone, Debug, Default)]
pub struct ListFields {
    pub str: HashMap<&'static str, String>,
    pub entryset: Option<Vec<String>>,
}

/// Sort data for a key: the joined string and the per-sortset values.
#[derive(Clone, Debug, Default)]
pub struct SortData {
    pub joined: String,
    pub parts: Vec<String>,
}

/// A Biber::DataList.
#[derive(Debug, Default)]
pub struct DataList {
    pub section: String,
    pub name: String,
    pub ltype: String,
    pub sortingtemplatename: String,
    pub sortingnamekeytemplatename: String,
    pub uniquenametemplatename: String,
    pub labelalphanametemplatename: String,
    pub namehashtemplatename: String,
    pub labelprefix: String,
    pub filters: Vec<Vec<(String, String)>>,
    /// The locale of the sortinit collator.
    pub sortinit_locale: String,
    pub keys: Vec<String>,
    pub unulchanged: bool,
    pub state: ListState,
}

/// All per-list state; `reset_state` clears it.
#[derive(Debug, Default)]
pub struct ListState {
    pub namelistdata: HashMap<Id, NameListData>,
    pub fields: HashMap<String, HashMap<String, String>>,
    pub entrysets: HashMap<String, Vec<String>>,
    pub uniquenamecount: HashMap<String, HashMap<String, HashSet<String>>>,
    pub uniquenamecount_all: HashMap<String, HashMap<String, HashSet<String>>>,
    pub ulc_partial: HashMap<String, i64>,
    pub ulc_final: HashMap<String, i64>,
    pub ulc_finalyear: HashMap<String, HashMap<String, i64>>,
    pub ulc_minyear: HashMap<String, HashMap<String, HashSet<String>>>,
    pub seenpa: HashMap<String, HashSet<String>>,
    pub seen_extradate: HashMap<String, i64>,
    pub seen_extraname: HashMap<String, i64>,
    pub seen_extratitle: HashMap<String, i64>,
    pub seen_extratitleyear: HashMap<String, i64>,
    pub seen_extraalpha: HashMap<String, i64>,
    pub seen_nametitledateparts: HashMap<String, i64>,
    pub seen_labelname: HashMap<String, i64>,
    pub seen_nametitle: HashMap<String, i64>,
    pub seen_titleyear: HashMap<String, i64>,
    pub seenname: HashMap<String, i64>,
    pub seentitle: HashMap<String, i64>,
    pub seenbaretitle: HashMap<String, i64>,
    pub seenwork: HashMap<String, i64>,
    pub ladisambiguation: HashMap<String, i64>,
    pub labelalphadata: HashMap<String, String>,
    pub extraalphadata: HashMap<String, i64>,
    pub extradatedata: HashMap<String, i64>,
    pub extranamedata: HashMap<String, i64>,
    pub extratitledata: HashMap<String, i64>,
    pub extratitleyeardata: HashMap<String, i64>,
    pub sortdata: HashMap<String, SortData>,
    pub sortinitdata: HashMap<String, String>,
}

pub const SEP: &str = "\u{10FFFD}";

impl DataList {
    pub fn reset_state(&mut self) {
        self.state = ListState::default();
    }

    pub fn get_entryfield(&self, key: &str, f: &str) -> Option<&str> {
        self.state.fields.get(key).and_then(|m| m.get(f)).map(String::as_str)
    }

    pub fn set_entryfield(&mut self, key: &str, f: &str, v: String) {
        self.state.fields.entry(key.to_string()).or_default().insert(f.to_string(), v);
    }

    pub fn nld(&self, nlid: Id) -> Option<&NameListData> {
        self.state.namelistdata.get(&nlid)
    }

    pub fn nd(&self, nlid: Id, nid: Id) -> Option<&NameData> {
        self.state.namelistdata.get(&nlid).and_then(|l| l.names.get(&nid))
    }

    pub fn nd_mut(&mut self, nlid: Id, nid: Id) -> &mut NameData {
        self.state.namelistdata.entry(nlid).or_default().names.entry(nid).or_default()
    }

    pub fn nld_mut(&mut self, nlid: Id) -> &mut NameListData {
        self.state.namelistdata.entry(nlid).or_default()
    }

    /// `set_namedis`.
    pub fn set_namedis(&mut self, nlid: Id, nid: Id, ns: String, nss: Vec<String>, nds: Vec<Dis>) {
        let d = self.nd_mut(nlid, nid);
        for (i, se) in nds.iter().enumerate() {
            if let Dis::Base(parts) = se {
                d.basenamestring = nss.get(i).cloned();
                d.basenamestringparts = parts.clone();
                break;
            }
        }
        d.namestring = ns;
        d.namestrings = nss;
        d.namedisschema = nds;
    }

    pub fn is_unbasepart(&self, nlid: Id, nid: Id, np: &str) -> bool {
        self.nd(nlid, nid).is_some_and(|d| d.basenamestringparts.iter().any(|p| p == np))
    }

    /// `get_unsummary`: 0, 1, 2, or None when no uniquename is set.
    pub fn get_unsummary(&self, nlid: Id, nid: Id) -> Option<i64> {
        let un = self.nd(nlid, nid)?.un.as_ref()?;
        Some(match un {
            Dis::Base(_) => 0,
            Dis::Part(_, l) if l == "none" => 0,
            Dis::Part(_, l) if l == "init" => 1,
            Dis::Part(_, l) if l == "full" || l == "fullonly" => 2,
            _ => 0,
        })
    }

    pub fn get_unpart(&self, nlid: Id, nid: Id) -> Option<String> {
        self.nd(nlid, nid)?.un.as_ref().map(|u| u.first().to_string())
    }

    /// `set_uniquename`: flags a change when the value differs.
    pub fn set_uniquename(&mut self, nlid: Id, nid: Id, s: Dis) {
        let changed = self.nd(nlid, nid).and_then(|d| d.un.as_ref()) != Some(&s);
        if changed {
            self.unulchanged = true;
        }
        self.nd_mut(nlid, nid).un = Some(s);
    }

    pub fn reset_uniquename(&mut self, nlid: Id, nid: Id) {
        let d = self.nd_mut(nlid, nid);
        d.un = Some(Dis::Base(d.basenamestringparts.clone()));
    }

    pub fn get_uniquelist(&self, nlid: Id) -> Option<usize> {
        self.nld(nlid).and_then(|l| l.ul)
    }

    pub fn add_uniquenamecount(&mut self, name: &str, ctx: &str, key: &str) {
        self.state.uniquenamecount.entry(name.to_string()).or_default().entry(ctx.to_string()).or_default().insert(key.to_string());
    }

    pub fn add_uniquenamecount_all(&mut self, name: &str, ctx: &str, key: &str) {
        self.state.uniquenamecount_all.entry(name.to_string()).or_default().entry(ctx.to_string()).or_default().insert(key.to_string());
    }

    pub fn get_numofuniquenames(&self, name: &str, ctx: &str) -> usize {
        self.state.uniquenamecount.get(name).and_then(|m| m.get(ctx)).map(HashSet::len).unwrap_or(0)
    }

    pub fn get_numofuniquenames_all(&self, name: &str, ctx: &str) -> usize {
        self.state.uniquenamecount_all.get(name).and_then(|m| m.get(ctx)).map(HashSet::len).unwrap_or(0)
    }

    pub fn reset_uniquenamecount(&mut self) {
        self.state.uniquenamecount.clear();
        self.state.uniquenamecount_all.clear();
    }

    pub fn reset_uniquelistcount(&mut self) {
        self.state.ulc_partial.clear();
        self.state.ulc_final.clear();
        self.state.ulc_finalyear.clear();
        self.state.ulc_minyear.clear();
    }

    /// `set_uniquelist`.
    pub fn set_uniquelist(&mut self, nlid: Id, num_names: usize, namelist: &[String], labelyear: Option<&str>, ul: &str, maxcn: i64, mincn: i64) {
        let mut uniquelist = namelist.len();
        let currval = self.get_uniquelist(nlid);
        if currval != Some(uniquelist) {
            self.unulchanged = true;
        }
        if uniquelist <= 1 {
            return;
        }
        if (num_names as i64) <= maxcn {
            return;
        }
        if (uniquelist as i64) <= mincn && mincn != num_names as i64 {
            return;
        }
        let j = namelist.join(SEP);
        if self.state.ulc_final.get(&j).copied().unwrap_or(0) > 1 {
            match self.namelist_differs_index(namelist) {
                Some(i) if i > 0 => uniquelist = i + 1,
                _ => return,
            }
        } else if num_names > uniquelist && !self.namelist_differs_nth(namelist, uniquelist, ul, labelyear) {
            uniquelist -= 1;
        }
        self.nld_mut(nlid).ul = Some(uniquelist);
    }

    fn namelist_differs_index(&self, list: &[String]) -> Option<usize> {
        let mut index: Option<usize> = None;
        for l_s in self.state.ulc_final.keys() {
            let l: Vec<&str> = perl_split_sep(l_s);
            if l.len() == list.len() && l.iter().zip(list).all(|(a, b)| *a == b) {
                continue;
            }
            for i in 0..list.len() {
                if l.get(i).is_some_and(|x| *x == list[i]) {
                    if index.is_none_or(|ix| i > ix) {
                        index = Some(i);
                    }
                } else {
                    break;
                }
            }
        }
        let ix = index?;
        if ix + 1 == list.len() { Some(ix) } else { Some(ix + 1) }
    }

    fn namelist_differs_nth(&self, list: &[String], n: usize, ul: &str, labelyear: Option<&str>) -> bool {
        let empty = HashMap::default();
        let unames = if ul == "minyear" { self.state.ulc_finalyear.get(labelyear.unwrap_or("")).unwrap_or(&empty) } else { &self.state.ulc_final };
        for l_s in unames.keys() {
            let l: Vec<&str> = perl_split_sep(l_s);
            if l.len() < list.len() {
                continue;
            }
            if l.get(n - 1).copied().unwrap_or("") == list.get(n - 1).map(String::as_str).unwrap_or("") {
                continue;
            }
            let a: Vec<&str> = list[..n.saturating_sub(1).min(list.len())].iter().map(String::as_str).collect();
            let b: Vec<&str> = (0..n.saturating_sub(1)).map(|i| l.get(i).copied().unwrap_or("")).collect();
            if a != b {
                continue;
            }
            return true;
        }
        false
    }

    pub fn incr_seen_nametitledateparts(&mut self, ns: &str, ys: &str) {
        let tmp = format!("{},{}", ns, ys);
        match self.state.seen_nametitledateparts.get_mut(&tmp) {
            None => {
                self.state.seen_nametitledateparts.insert(tmp, 1);
            }
            Some(v) => {
                if !ns.is_empty() && ns != "0" {
                    *v += 1;
                }
            }
        }
    }

    fn incr_seen_guarded(m: &mut HashMap<String, i64>, a: &str, b: &str, guard: &str) {
        let tmp = format!("{},{}", a, b);
        let v = m.entry(tmp).or_insert(0);
        if *v == 0 || (!guard.is_empty() && guard != "0") {
            *v += 1;
        }
    }

    pub fn incr_seen_nametitle(&mut self, ns: &str, ts: &str) {
        Self::incr_seen_guarded(&mut self.state.seen_nametitle, ns, ts, ts);
    }

    pub fn incr_seen_titleyear(&mut self, ts: &str, ys: &str) {
        Self::incr_seen_guarded(&mut self.state.seen_titleyear, ts, ys, ts);
    }
}

/// Perl `split("\x{10FFFD}", $s)`: trailing empty fields are dropped.
fn perl_split_sep(s: &str) -> Vec<&str> {
    let mut v: Vec<&str> = s.split(SEP).collect();
    while v.last().is_some_and(|x| x.is_empty()) {
        v.pop();
    }
    v
}

/// Increment a counter and return its new value.
pub fn incr(m: &mut HashMap<String, i64>, k: &str) -> i64 {
    let v = m.entry(k.to_string()).or_insert(0);
    *v += 1;
    *v
}
