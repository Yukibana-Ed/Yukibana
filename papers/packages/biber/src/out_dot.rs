//! Biber::Output::dot: the GraphViz picture of the entries and how they
//! inherit from each other (`--output-format=dot`), and the graph state
//! (`Biber::Config->set_graph`) the processing records for it.

use std::collections::{BTreeMap, BTreeSet};

/// `$CONFIG->{state}{graph}`: what DOT output draws.
#[derive(Clone, Debug, Default)]
pub struct Graph {
    /// set -> members.
    pub settomem: BTreeMap<String, BTreeSet<String>>,
    /// member -> set.
    pub memtoset: BTreeMap<String, String>,
    /// entry -> its xref target.
    pub xref: BTreeMap<String, String>,
    /// related key -> its clones.
    pub reltoclone: BTreeMap<String, BTreeSet<String>>,
    /// clone -> the entries it is related to.
    pub clonetotarget: BTreeMap<String, BTreeSet<String>>,
    /// type (crossref, xdata) -> source -> source field -> target -> target fields.
    pub inherit: BTreeMap<String, BTreeMap<String, BTreeMap<String, BTreeMap<String, Vec<String>>>>>,
}

impl Graph {
    /// `set_graph('set', $set, $member)`.
    pub fn set(&mut self, set: &str, member: &str) {
        self.settomem.entry(set.to_string()).or_default().insert(member.to_string());
        self.memtoset.insert(member.to_string(), set.to_string());
    }

    /// `set_graph('related', $clone, $related, $target)`.
    pub fn related(&mut self, clone: &str, related: &str, target: &str) {
        self.reltoclone.entry(related.to_string()).or_default().insert(clone.to_string());
        self.clonetotarget.entry(clone.to_string()).or_default().insert(target.to_string());
    }

    /// `set_graph($type, $source, $target, $sourcefield, $targetfield)` for
    /// crossref and xdata inheritance.
    pub fn inherit(&mut self, kind: &str, source: &str, target: &str, sf: &str, tf: &str) {
        self.inherit
            .entry(kind.to_string())
            .or_default()
            .entry(source.to_string())
            .or_default()
            .entry(sf.to_string())
            .or_default()
            .entry(target.to_string())
            .or_default()
            .push(tf.to_string());
    }
}

#[cfg(any(feature = "dot", not(target_arch = "wasm32")))]
mod writer {
    use super::Graph;
    use crate::biber::Biber;
    use crate::entry::Value;
    use std::collections::{BTreeMap, BTreeSet};

    const HEAD: &str = "digraph Biberdata {\n  compound = true;\n  edge [ arrowhead=open ];\n  graph [ style=filled, rankdir=LR ];\n  node [\n    fontsize=10,\n    fillcolor=white,\n    style=filled,\n    shape=box ];\n\n";

    struct State<'g> {
        graph: &'g Graph,
        field: bool,
        ind: usize,
        edges: String,
        seen: BTreeSet<String>,
        linknode: BTreeMap<String, String>,
        drawn: BTreeSet<(String, String)>,
    }

    impl State<'_> {
        fn pad(&self) -> String {
            " ".repeat(self.ind)
        }

        fn both(&self, s: &str, f: &str, t: &str) -> bool {
            self.seen.contains(&format!("{}/{}/{}", s, s, f)) && self.seen.contains(&format!("{}/{}/{}", s, s, t))
        }

        fn link(&self, k: &str) -> String {
            self.linknode.get(k).cloned().unwrap_or_default()
        }

        fn inheritance(&mut self, kind: &str, s: &str) {
            let color = if kind == "crossref" { "#7d7879" } else { "#2ca314" };
            let Some(gr) = self.graph.inherit.get(kind) else { return };
            let pad = self.pad();
            for (fe, v) in gr {
                for (ff, w) in v {
                    for (te, tfs) in w {
                        if self.field {
                            for tf in tfs {
                                if !self.both(s, fe, te) {
                                    continue;
                                }
                                self.edges.push_str(&format!(
                                    "{pad}\"section{s}/{fe}/{ff}\" -> \"section{s}/{te}/{tf}\" [ penwidth=\"2.0\", color=\"{color}\", tooltip=\"{te}/{} inherited via {} from {fe}/{}\" ]\n",
                                    tf.to_uppercase(),
                                    kind.to_uppercase(),
                                    ff.to_uppercase()
                                ));
                            }
                        } else {
                            if !self.both(s, fe, te) {
                                continue;
                            }
                            let e = (format!("section{s}/{fe}"), format!("section{s}/{te}"));
                            if !self.drawn.insert(e) {
                                continue;
                            }
                            self.edges.push_str(&format!("{pad}\"section{s}/{fe}\" -> \"section{s}/{te}\" [ penwidth=\"2.0\", color=\"{color}\", tooltip=\"{te} inherits via {kind} from {fe}\" ]\n"));
                        }
                    }
                }
            }
        }

        fn xref(&mut self, s: &str) {
            let pad = self.pad();
            for (fe, te) in &self.graph.xref {
                if !self.both(s, fe, te) {
                    continue;
                }
                if self.field {
                    let (fl, tl) = (self.link(fe), self.link(te));
                    self.edges.push_str(&format!("{pad}\"section{s}/{fe}/{fl}\" -> \"section{s}/{te}/{tl}\" [ penwidth=\"2.0\", style=\"dashed\", color=\"#7d7879\", ltail=\"cluster_section{s}/{fe}\", lhead=\"cluster_section{s}/{te}\", tooltip=\"{fe} XREFS {te}\" ]\n"));
                } else {
                    self.edges.push_str(&format!("{pad}\"section{s}/{fe}\" -> \"section{s}/{te}\" [ penwidth=\"2.0\", style=\"dashed\", color=\"#7d7879\", tooltip=\"{fe} XREFS {te}\" ]\n"));
                }
            }
        }

        fn related(&mut self, s: &str) {
            let pad = self.pad();
            if self.graph.reltoclone.is_empty() && self.graph.clonetotarget.is_empty() {
                return;
            }
            for (fe, m) in &self.graph.clonetotarget {
                for te in m {
                    if !self.both(s, fe, te) {
                        continue;
                    }
                    if self.field {
                        let (fl, tl) = (self.link(fe), self.link(te));
                        self.edges.push_str(&format!("{pad}\"section{s}/{fe}/{fl}\" -> \"section{s}/{te}/{tl}\" [ penwidth=\"2.0\", color=\"#ad1741\", ltail=\"cluster_section{s}/{fe}\", lhead=\"cluster_section{s}/{te}\", tooltip=\"{fe} is a related entry of {te}\" ]\n"));
                    } else {
                        self.edges.push_str(&format!("{pad}\"section{s}/{fe}\" -> \"section{s}/{te}\" [ penwidth=\"2.0\", color=\"#ad1741\", tooltip=\"{fe} is a related entry of {te}\" ]\n"));
                    }
                }
            }
            for (fe, m) in &self.graph.reltoclone {
                for te in m {
                    if !self.both(s, fe, te) {
                        continue;
                    }
                    if self.field {
                        let (fl, tl) = (self.link(fe), self.link(te));
                        self.edges.push_str(&format!("{pad}\"section{s}/{fe}/{fl}\" -> \"section{s}/{te}/{tl}\" [ style=\"dashed\", penwidth=\"2.0\", color=\"#ad1741\", ltail=\"cluster_section{s}/{fe}\", lhead=\"cluster_section{s}/{te}\", tooltip=\"{te} is a clone of {fe}\" ]\n"));
                    } else {
                        self.edges.push_str(&format!("{pad}\"section{s}/{fe}\" -> \"section{s}/{te}\" [ style=\"dashed\", penwidth=\"2.0\", color=\"#ad1741\", tooltip=\"{te} is a clone of {fe}\" ]\n"));
                    }
                }
            }
        }
    }

    impl Biber<'_> {
        /// The DOT output (`Biber::Output::dot::output`): every section's
        /// entries as nodes (or field clusters with `dot_include=field`) and
        /// the inheritance edges `dot_include` asks for.
        pub fn dot_text(&mut self) -> String {
            let gopt = |o: &str| self.cfg.dot_include.iter().any(|d| d == o);
            let (gsection, gfield) = (gopt("section"), gopt("field"));
            let kinds: Vec<(&str, bool)> = vec![("crossref", gopt("crossref")), ("xdata", gopt("xdata")), ("xref", gopt("xref")), ("related", gopt("related"))];
            let mut st = State { graph: &self.graph, field: gfield, ind: 2, edges: String::new(), seen: BTreeSet::new(), linknode: BTreeMap::new(), drawn: BTreeSet::new() };
            let mut g = String::new();
            let mut order: Vec<usize> = (0..self.sections.len()).collect();
            order.sort_by(|a, b| crate::utils::perl_num(&self.sections[*a].number).total_cmp(&crate::utils::perl_num(&self.sections[*b].number)));
            for si in order {
                let sec = &self.sections[si];
                let s = sec.number.clone();
                if gsection {
                    let p = st.pad();
                    g.push_str(&format!("{p}subgraph \"cluster_section{s}\" {{\n"));
                    st.ind += 2;
                    let p = st.pad();
                    g.push_str(&format!("{p}label=\"Section {s}\";\n{p}tooltip=\"Section {s}\";\n{p}fontsize=\"10\";\n{p}fontname=serif;\n{p}fillcolor=\"#fce3fa\";\n\n"));
                }
                let mut keys: Vec<&String> = sec.bibentries.keys().collect();
                keys.sort();
                let has_sets = !st.graph.settomem.is_empty() || !st.graph.memtoset.is_empty();
                for ck in keys {
                    let be = &sec.bibentries[ck];
                    st.seen.insert(format!("{s}/{s}/{ck}"));
                    let et = be.entrytype().to_uppercase();
                    let mut c = if sec.has_citekey(ck) { "#a0d0ff" } else { "#deefff" };
                    if let Some(Value::Str(o)) = be.get("options") {
                        if o.contains("skipbib") || o.contains("skiplab") {
                            c = "#fdffd9";
                        }
                    }
                    if sec.citekey_alias.contains_key(ck.as_str()) {
                        c = "#a1edec";
                    }
                    let member_of = if has_sets { st.graph.memtoset.get(ck.as_str()).cloned() } else { None };
                    if let Some(set) = &member_of {
                        let p = st.pad();
                        g.push_str(&format!("{p}subgraph \"cluster_{s}/set_{set}\" {{\n"));
                        st.ind += 2;
                        let p = st.pad();
                        g.push_str(&format!("{p}label=\"{set} (SET)\";\n{p}tooltip=\"{set} (SET)\";\n{p}fontsize=\"10\";\n{p}fontname=serif;\n{p}fillcolor=\"#e3dadc\";\n\n"));
                    }
                    if has_sets && st.graph.settomem.contains_key(ck.as_str()) {
                        continue;
                    }
                    let mut aliases = String::new();
                    for (a, real) in &sec.citekey_alias {
                        if real == ck {
                            aliases.push_str(&format!("\\n{} (alias)", a));
                        }
                    }
                    if gfield {
                        let p = st.pad();
                        g.push_str(&format!("{p}subgraph \"cluster_section{s}/{ck}\" {{\n"));
                        st.ind += 2;
                        let p = st.pad();
                        g.push_str(&format!("{p}fontsize=\"10\";\n{p}label=\"{ck} ({et}){aliases}\";\n{p}tooltip=\"{ck} ({et})\";\n{p}fillcolor=\"{c}\";\n\n"));
                        let fields = be.datafield_names();
                        for f in &fields {
                            g.push_str(&format!("{p}\"section{s}/{ck}/{f}\" [ label=\"{}\" ]\n", f.to_uppercase()));
                        }
                        st.ind -= 2;
                        let p = st.pad();
                        g.push_str(&format!("{p}}}\n\n"));
                        st.linknode.insert(ck.clone(), fields.get(fields.len() / 2).cloned().unwrap_or_default());
                    } else {
                        let p = st.pad();
                        g.push_str(&format!("{p}\"section{s}/{ck}\" [ label=\"{ck} ({et}){aliases}\", fillcolor=\"{c}\", tooltip=\"{ck} ({et})\" ]\n"));
                    }
                    if member_of.is_some() {
                        let p = st.pad();
                        g.push_str(&format!("{p}}}\n\n"));
                        st.ind -= 2;
                    }
                }
                for (k, on) in &kinds {
                    if !on {
                        continue;
                    }
                    match *k {
                        "xref" => st.xref(&s),
                        "related" => st.related(&s),
                        kind => st.inheritance(kind, &s),
                    }
                }
                if gsection {
                    let p = st.pad();
                    g.push_str(&format!("{p}}}\n\n"));
                    st.ind -= 2;
                }
            }
            format!("{HEAD}{g}\n\n{}\n}}\n", st.edges)
        }
    }
}
