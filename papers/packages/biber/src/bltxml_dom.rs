//! A small mutable XML tree with the XPath subset that biblatexml source
//! maps use (XML::LibXML's `findnodes`, `findvalue`, `exists`,
//! `cloneNode`, `unbindNode`, `setAttribute`, `appendChild`).
//!
//! Element names are kept as qualified names; an element in the biblatexml
//! namespace is always named `bltx:<local>`, whatever prefix the file used,
//! as biber's XPath context registers that prefix.

/// The biblatexml namespace.
pub const BLTX_NS: &str = "http://biblatex-biber.sourceforge.net/biblatexml";

/// A child of an element.
#[derive(Clone, Debug)]
pub enum Child {
    El(usize),
    Text(String),
}

/// An element (index 0 is the document node, named "").
#[derive(Clone, Debug, Default)]
pub struct El {
    pub name: String,
    pub attrs: Vec<(String, String)>,
    pub children: Vec<Child>,
    pub parent: Option<usize>,
}

/// A node an XPath selects.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NodeRef {
    El(usize),
    /// Element and attribute name.
    Attr(usize, String),
    /// Element and child index of the text node.
    Text(usize, usize),
}

/// The tree: an arena of elements.
#[derive(Clone, Debug, Default)]
pub struct Dom {
    pub els: Vec<El>,
}

impl Dom {
    /// Build a tree from XML text. Returns the parser's message when the
    /// text is not well-formed.
    pub fn parse(text: &str) -> Result<Dom, String> {
        let opts = roxmltree::ParsingOptions { allow_dtd: true, ..Default::default() };
        let doc = roxmltree::Document::parse_with_options(text, opts).map_err(|e| e.to_string())?;
        let mut dom = Dom { els: vec![El::default()] };
        let root = doc.root_element();
        let r = dom.import(root, 0);
        dom.els[0].children.push(Child::El(r));
        Ok(dom)
    }

    fn import(&mut self, n: roxmltree::Node, parent: usize) -> usize {
        let tn = n.tag_name();
        let name = match tn.namespace() {
            Some(BLTX_NS) => format!("bltx:{}", tn.name()),
            Some(ns) => match n.lookup_prefix(ns) {
                Some(p) if !p.is_empty() => format!("{}:{}", p, tn.name()),
                _ => tn.name().to_string(),
            },
            None => tn.name().to_string(),
        };
        let attrs = n.attributes().map(|a| (a.name().to_string(), a.value().to_string())).collect();
        let id = self.els.len();
        self.els.push(El { name, attrs, children: Vec::new(), parent: Some(parent) });
        for c in n.children() {
            if c.is_element() {
                let ci = self.import(c, id);
                self.els[id].children.push(Child::El(ci));
            } else if c.is_text() {
                let t = c.text().unwrap_or("").to_string();
                match self.els[id].children.last_mut() {
                    Some(Child::Text(prev)) => prev.push_str(&t),
                    _ => self.els[id].children.push(Child::Text(t)),
                }
            }
        }
        id
    }

    /// `getAttribute`: the attribute's value, if present.
    pub fn attr(&self, e: usize, name: &str) -> Option<&str> {
        self.els[e].attrs.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }

    /// `setAttribute`: set or add an attribute.
    pub fn set_attr(&mut self, e: usize, name: &str, value: &str) {
        match self.els[e].attrs.iter_mut().find(|(k, _)| k == name) {
            Some(a) => a.1 = value.to_string(),
            None => self.els[e].attrs.push((name.to_string(), value.to_string())),
        }
    }

    /// The element children of `e`, in document order.
    pub fn child_els(&self, e: usize) -> Vec<usize> {
        self.els[e].children.iter().filter_map(|c| if let Child::El(i) = c { Some(*i) } else { None }).collect()
    }

    /// `textContent` of an element: all descendant text.
    pub fn text(&self, e: usize) -> String {
        let mut s = String::new();
        self.text_into(e, &mut s);
        s
    }

    fn text_into(&self, e: usize, s: &mut String) {
        for c in &self.els[e].children {
            match c {
                Child::Text(t) => s.push_str(t),
                Child::El(i) => self.text_into(*i, s),
            }
        }
    }

    /// The string value of a selected node.
    pub fn value(&self, n: &NodeRef) -> String {
        match n {
            NodeRef::El(e) => self.text(*e),
            NodeRef::Attr(e, a) => self.attr(*e, a).unwrap_or("").to_string(),
            NodeRef::Text(e, i) => match self.els[*e].children.get(*i) {
                Some(Child::Text(t)) => t.clone(),
                _ => String::new(),
            },
        }
    }

    /// `nodeName` of a selected node.
    pub fn node_name(&self, n: &NodeRef) -> String {
        match n {
            NodeRef::El(e) => self.els[*e].name.clone(),
            NodeRef::Attr(_, a) => a.clone(),
            NodeRef::Text(..) => "#text".into(),
        }
    }

    /// A new detached element.
    pub fn new_el(&mut self, name: &str) -> usize {
        self.els.push(El { name: name.to_string(), ..Default::default() });
        self.els.len() - 1
    }

    /// `appendChild`: move `c` (detaching it first) to the end of `p`.
    pub fn append(&mut self, p: usize, c: usize) {
        self.unbind(c);
        self.els[c].parent = Some(p);
        self.els[p].children.push(Child::El(c));
    }

    /// `appendTextNode`.
    pub fn append_text(&mut self, p: usize, t: &str) {
        self.els[p].children.push(Child::Text(t.to_string()));
    }

    /// `unbindNode` of an element: detach it from its parent.
    pub fn unbind(&mut self, e: usize) {
        if let Some(p) = self.els[e].parent.take() {
            self.els[p].children.retain(|c| !matches!(c, Child::El(i) if *i == e));
        }
    }

    /// `unbindNode` of any selected node.
    pub fn unbind_ref(&mut self, n: &NodeRef) {
        match n {
            NodeRef::El(e) => self.unbind(*e),
            NodeRef::Attr(e, a) => self.els[*e].attrs.retain(|(k, _)| k != a),
            NodeRef::Text(e, i) => {
                if *i < self.els[*e].children.len() {
                    self.els[*e].children.remove(*i);
                }
            }
        }
    }

    /// `cloneNode(1)`: a detached deep copy.
    pub fn clone_deep(&mut self, e: usize) -> usize {
        let src = self.els[e].clone();
        let id = self.new_el(&src.name);
        self.els[id].attrs = src.attrs;
        for c in src.children {
            match c {
                Child::Text(t) => self.els[id].children.push(Child::Text(t)),
                Child::El(i) => {
                    let ci = self.clone_deep(i);
                    self.els[ci].parent = Some(id);
                    self.els[id].children.push(Child::El(ci));
                }
            }
        }
        id
    }

    /// `findnodes`: evaluate an XPath (subset: `/`-separated child, `.`,
    /// `..`, `*`, `@attr` and `text()` steps, predicates `[n]`, `[@a='v']`,
    /// `[@a]`, `[text()='v']`, `[child='v']`) from `ctx`. An expression
    /// outside the subset selects nothing.
    pub fn find(&self, ctx: usize, path: &str) -> Vec<NodeRef> {
        let path = path.trim();
        let (start, rest) = match path.strip_prefix('/') {
            Some(r) => (0, r),
            None => (ctx, path),
        };
        let mut cur = vec![NodeRef::El(start)];
        for step in split_steps(rest) {
            let mut next = Vec::new();
            for n in &cur {
                let NodeRef::El(e) = n else { continue };
                for r in self.step(*e, &step) {
                    if !next.contains(&r) {
                        next.push(r);
                    }
                }
            }
            cur = next;
        }
        cur
    }

    /// The first node `find` selects.
    pub fn find1(&self, ctx: usize, path: &str) -> Option<NodeRef> {
        self.find(ctx, path).into_iter().next()
    }

    /// `exists`.
    pub fn exists(&self, ctx: usize, path: &str) -> bool {
        !self.find(ctx, path).is_empty()
    }

    /// `findvalue`: the string value of the first selected node ("" when none).
    pub fn findvalue(&self, ctx: usize, path: &str) -> String {
        self.find1(ctx, path).map(|n| self.value(&n)).unwrap_or_default()
    }

    fn step(&self, e: usize, step: &str) -> Vec<NodeRef> {
        let (test, preds) = split_preds(step);
        let mut cands: Vec<NodeRef> = match test.as_str() {
            "" | "." => vec![NodeRef::El(e)],
            ".." => self.els[e].parent.map(NodeRef::El).into_iter().collect(),
            "text()" => self.els[e].children.iter().enumerate().filter(|(_, c)| matches!(c, Child::Text(_))).map(|(i, _)| NodeRef::Text(e, i)).collect(),
            t if t.starts_with('@') => {
                let a = &t[1..];
                if self.attr(e, a).is_some() { vec![NodeRef::Attr(e, a.to_string())] } else { Vec::new() }
            }
            t => self.child_els(e).into_iter().filter(|c| t == "*" || self.els[*c].name == t).map(NodeRef::El).collect(),
        };
        for p in preds {
            let p = p.trim();
            if let Ok(n) = p.parse::<usize>() {
                cands = cands.into_iter().nth(n.wrapping_sub(1)).into_iter().collect();
            } else {
                cands.retain(|c| self.pred(c, p));
            }
        }
        cands
    }

    fn pred(&self, n: &NodeRef, p: &str) -> bool {
        let NodeRef::El(e) = n else { return false };
        let (lhs, rhs, neg) = match p.find("!=") {
            Some(i) => (p[..i].trim(), Some(p[i + 2..].trim()), true),
            None => match p.find('=') {
                Some(i) => (p[..i].trim(), Some(p[i + 1..].trim()), false),
                None => (p, None, false),
            },
        };
        let vals: Vec<String> = if let Some(a) = lhs.strip_prefix('@') {
            self.attr(*e, a).map(str::to_string).into_iter().collect()
        } else if lhs == "." {
            vec![self.text(*e)]
        } else {
            self.find(*e, lhs).iter().map(|x| self.value(x)).collect()
        };
        match rhs {
            None => !vals.is_empty(),
            Some(r) => {
                let lit = r.trim_matches(|c| c == '\'' || c == '"');
                if neg { vals.iter().any(|v| v != lit) } else { vals.iter().any(|v| v == lit) }
            }
        }
    }
}

/// Split a path on `/` outside predicates and quotes, dropping a leading
/// `.` step.
fn split_steps(p: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut depth = 0;
    let mut quote: Option<char> = None;
    for c in p.chars() {
        match quote {
            Some(q) => {
                if c == q {
                    quote = None;
                }
                cur.push(c);
            }
            None => match c {
                '\'' | '"' => {
                    quote = Some(c);
                    cur.push(c);
                }
                '[' => {
                    depth += 1;
                    cur.push(c);
                }
                ']' => {
                    depth -= 1;
                    cur.push(c);
                }
                '/' if depth == 0 => out.push(std::mem::take(&mut cur)),
                _ => cur.push(c),
            },
        }
    }
    out.push(cur);
    out.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty() && s != ".").collect()
}

/// Split `name[p1][p2]` into the node test and the predicates.
fn split_preds(step: &str) -> (String, Vec<String>) {
    let Some(i) = step.find('[') else { return (step.to_string(), Vec::new()) };
    let test = step[..i].trim().to_string();
    let mut preds = Vec::new();
    let mut cur = String::new();
    let mut depth = 0;
    let mut quote: Option<char> = None;
    for c in step[i..].chars() {
        if let Some(q) = quote {
            if c == q {
                quote = None;
            }
            cur.push(c);
            continue;
        }
        match c {
            '\'' | '"' => {
                quote = Some(c);
                cur.push(c);
            }
            '[' => {
                if depth > 0 {
                    cur.push(c);
                }
                depth += 1;
            }
            ']' => {
                depth -= 1;
                if depth == 0 {
                    preds.push(std::mem::take(&mut cur));
                } else {
                    cur.push(c);
                }
            }
            _ => {
                if depth > 0 {
                    cur.push(c);
                }
            }
        }
    }
    (test, preds)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn xpath_subset() {
        let d = Dom::parse(r#"<bltx:entries xmlns:bltx="http://biblatex-biber.sourceforge.net/biblatexml"><bltx:entry id="a"><bltx:names type="author"><bltx:name><bltx:namepart type="family">X</bltx:namepart></bltx:name><bltx:name g="1"><bltx:namepart type="family">Y</bltx:namepart></bltx:name></bltx:names></bltx:entry></bltx:entries>"#).expect("xml");
        let e = match d.find1(0, "/bltx:entries/bltx:entry[@id='a']") {
            Some(NodeRef::El(e)) => e,
            _ => panic!("entry"),
        };
        assert_eq!(d.findvalue(e, "./bltx:names[@type='author']/bltx:name[2]/bltx:namepart[@type = 'family']"), "Y");
        assert_eq!(d.findvalue(e, "./bltx:names[@type='author']/bltx:name[2]/@g"), "1");
        assert!(!d.exists(e, "./bltx:names[@type='editor']"));
    }
}
