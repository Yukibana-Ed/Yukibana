//! Perl regular expressions from user data (sourcemaps, nosort, noinit ...)
//! run with fancy-regex after a small syntax translation.
//!
//! Known gaps: recursion (`(?1)`, `(?R)`), code blocks, `\G`, `\K` and
//! Perl's `$`-before-final-newline in the middle of a pattern with `/m`.

use std::fmt;

/// A compiled Perl regex.
#[derive(Clone)]
pub struct PerlRegex {
    pub source: std::rc::Rc<str>,
    re: std::rc::Rc<fancy_regex::Regex>,
}

impl fmt::Debug for PerlRegex {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "PerlRegex({:?})", self.source)
    }
}

/// Translate Perl regex syntax to fancy-regex syntax.
pub fn translate(p: &str) -> String {
    translate_with(p, false, false)
}

/// Translate with Perl's /x (`x`: whitespace and comments outside classes are
/// dropped here) and /m (`m`: `$` matches before any newline) semantics.
pub fn translate_with(p: &str, x: bool, m: bool) -> String {
    let mut out = String::with_capacity(p.len() + 8);
    let chars: Vec<char> = p.chars().collect();
    let mut i = 0;
    let mut in_class = false;
    let mut quoting = false;
    while i < chars.len() {
        let c = chars[i];
        if quoting {
            if c == '\\' && chars.get(i + 1) == Some(&'E') {
                quoting = false;
                i += 2;
                continue;
            }
            out.push_str(&fancy_regex::escape(&c.to_string()));
            i += 1;
            continue;
        }
        if c == '\\' {
            let Some(&n) = chars.get(i + 1) else {
                out.push('\\');
                i += 1;
                continue;
            };
            match n {
                'Q' => {
                    quoting = true;
                    i += 2;
                    continue;
                }
                'E' => {
                    i += 2;
                    continue;
                }
                'h' => out.push_str(if in_class { r"\t \xA0\x{1680}\x{180E}\x{2000}-\x{200A}\x{202F}\x{205F}\x{3000}" } else { r"[\t \xA0\x{1680}\x{180E}\x{2000}-\x{200A}\x{202F}\x{205F}\x{3000}]" }),
                'H' => out.push_str(r"[^\t \xA0\x{1680}\x{180E}\x{2000}-\x{200A}\x{202F}\x{205F}\x{3000}]"),
                'v' => out.push_str(if in_class { r"\n\x0B\x0C\r\x{85}\x{2028}\x{2029}" } else { r"[\n\x0B\x0C\r\x{85}\x{2028}\x{2029}]" }),
                'V' => out.push_str(r"[^\n\x0B\x0C\r\x{85}\x{2028}\x{2029}]"),
                'R' => out.push_str(r"(?:\r\n|[\n\x0B\x0C\r\x{85}\x{2028}\x{2029}])"),
                'Z' => out.push_str(r"(?=\n?\z)"),
                'X' => out.push_str(r"(?:\P{M}\p{M}*)"),
                _ => {
                    out.push('\\');
                    out.push(n);
                }
            }
            i += 2;
            continue;
        }
        if in_class {
            if c == ']' {
                in_class = false;
            }
            if c == '[' && chars.get(i + 1) == Some(&':') {
                // POSIX class: copy through to :]
                let rest: String = chars[i..].iter().collect();
                if let Some(end) = rest.find(":]") {
                    out.push_str(&rest[..end + 2]);
                    i += rest[..end + 2].chars().count();
                    continue;
                }
            }
            if c == '[' {
                out.push_str(r"\[");
                i += 1;
                continue;
            }
            out.push(c);
            i += 1;
            continue;
        }
        if x && (c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\x0C') {
            i += 1;
            continue;
        }
        if x && c == '#' {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        match c {
            '[' => {
                in_class = true;
                out.push('[');
                // a leading ] or ^] is literal
                if chars.get(i + 1) == Some(&'^') {
                    out.push('^');
                    i += 1;
                }
                if chars.get(i + 1) == Some(&']') {
                    out.push_str(r"\]");
                    i += 1;
                }
            }
            '$' => out.push_str(if m { r"(?m:$)" } else { r"(?=\n?\z)" }),
            _ => out.push(c),
        }
        i += 1;
    }
    out
}

impl PerlRegex {
    /// Compile a Perl pattern. Errors carry the compiler's message.
    pub fn new(p: &str) -> Result<Self, String> {
        Self::with_flags(p, false)
    }

    /// Compile with the /i flag when `ci`.
    pub fn with_flags(p: &str, ci: bool) -> Result<Self, String> {
        Self::compile(p, ci, false)
    }

    /// Compile as Perl's `/xms` (plus `/i` when `ci`), the flags biber uses
    /// for user regexes in sourcemaps and the no* options.
    pub fn xms(p: &str, ci: bool) -> Result<Self, String> {
        Self::compile(p, ci, true)
    }

    /// Compiled patterns are memoised per thread: biber compiles user
    /// regexes (source maps, separators) for every entry and field.
    fn compile(p: &str, ci: bool, xms: bool) -> Result<Self, String> {
        thread_local! {
            static CACHE: std::cell::RefCell<crate::fxhash::HashMap<(String, bool, bool), Result<PerlRegex, String>>> = std::cell::RefCell::new(crate::fxhash::HashMap::default());
        }
        let k = (p.to_string(), ci, xms);
        if let Some(r) = CACHE.with(|c| c.borrow().get(&k).cloned()) {
            return r;
        }
        let r = Self::compile_uncached(p, ci, xms);
        CACHE.with(|c| c.borrow_mut().insert(k, r.clone()));
        r
    }

    fn compile_uncached(p: &str, ci: bool, xms: bool) -> Result<Self, String> {
        let t = translate_with(p, xms, xms);
        let t = match (ci, xms) {
            (true, true) => format!("(?ims){}", t),
            (true, false) => format!("(?i){}", t),
            (false, true) => format!("(?ms){}", t),
            (false, false) => t,
        };
        let re = fancy_regex::RegexBuilder::new(&t).backtrack_limit(10_000_000).build().map_err(|e| e.to_string())?;
        Ok(PerlRegex { source: p.into(), re: std::rc::Rc::new(re) })
    }

    pub fn is_match(&self, s: &str) -> bool {
        self.re.is_match(s).unwrap_or(false)
    }

    /// The whole match and capture groups of the first match, or None.
    pub fn captures(&self, s: &str) -> Option<Vec<Option<String>>> {
        let c = self.re.captures(s).ok()??;
        Some((0..c.len()).map(|i| c.get(i).map(|m| m.as_str().to_string())).collect())
    }

    /// Replace all matches with the result of `f` applied to the captures
    /// (Perl `s/re/.../ge`).
    pub fn replace_all_with(&self, s: &str, mut f: impl FnMut(&[Option<&str>]) -> String) -> String {
        let mut out = String::with_capacity(s.len());
        let mut last = 0;
        let mut pos = 0;
        while pos <= s.len() {
            let Ok(Some(c)) = self.re.captures_from_pos(s, pos) else { break };
            let m = c.get(0).expect("group 0");
            let groups: Vec<Option<&str>> = (0..c.len()).map(|i| c.get(i).map(|m| m.as_str())).collect();
            out.push_str(&s[last..m.start()]);
            out.push_str(&f(&groups));
            last = m.end();
            if m.end() == m.start() {
                // advance one char after an empty match
                match s[m.end()..].chars().next() {
                    Some(ch) => {
                        out.push(ch);
                        pos = m.end() + ch.len_utf8();
                        last = pos;
                    }
                    None => break,
                }
            } else {
                pos = m.end();
            }
        }
        if last <= s.len() {
            out.push_str(&s[last..]);
        }
        out
    }

    /// Every match as (character offset of its start, matched text), the
    /// `$-[0]` positions of a `while (/re/g)` loop.
    pub fn find_iter_chars(&self, s: &str) -> Vec<(usize, String)> {
        let mut v = Vec::new();
        let mut pos = 0;
        while pos <= s.len() {
            let Ok(Some(m)) = self.re.find_from_pos(s, pos) else { break };
            v.push((s[..m.start()].chars().count(), m.as_str().to_string()));
            pos = if m.end() > m.start() { m.end() } else { m.end() + s[m.end()..].chars().next().map_or(1, char::len_utf8) };
        }
        v
    }

    /// Delete all matches (`s/re//g`).
    pub fn delete_all(&self, s: &str) -> String {
        self.replace_all_with(s, |_| String::new())
    }

    /// Split like Perl `split /re/, s` (trailing empty fields removed).
    pub fn split(&self, s: &str) -> Vec<String> {
        let mut v = Vec::new();
        let mut last = 0;
        let mut pos = 0;
        while pos < s.len() {
            let Ok(Some(m)) = self.re.find_from_pos(s, pos) else { break };
            if m.end() == m.start() {
                // empty match splits between characters (not at position 0)
                let ch = s[m.start()..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
                if m.start() == 0 {
                    pos = ch;
                    continue;
                }
                v.push(s[last..m.start()].to_string());
                last = m.start();
                pos = m.start() + ch;
                continue;
            }
            if !(m.start() == 0 && m.end() > 0 && last == 0 && v.is_empty() && m.start() == last) || true {
                v.push(s[last..m.start()].to_string());
            }
            last = m.end();
            pos = m.end();
        }
        v.push(s[last..].to_string());
        while v.last().is_some_and(|x| x.is_empty()) {
            v.pop();
        }
        v
    }
}

/// Perl `quotemeta`.
pub fn quotemeta(s: &str) -> String {
    let mut o = String::with_capacity(s.len() * 2);
    for c in s.chars() {
        if c.is_ascii() && !(c.is_ascii_alphanumeric() || c == '_') {
            o.push('\\');
        }
        o.push(c);
    }
    o
}

/// Interpolate a Perl double-quoted string with capture variables
/// (`$1`, `${1}`, `$&`) and backslash escapes (`\u`, `\l`, `\U`, `\L`, `\E`).
pub fn interpolate_dq(tmpl: &str, caps: &[Option<&str>]) -> String {
    let chars: Vec<char> = tmpl.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    let mut next_case: Option<char> = None;
    let mut span_case: Option<char> = None;
    let push = |out: &mut String, s: &str, next_case: &mut Option<char>, span_case: Option<char>| {
        let mut s = match span_case {
            Some('U') => s.to_uppercase(),
            Some('L') => s.to_lowercase(),
            _ => s.to_string(),
        };
        if let Some(nc) = next_case.take() {
            let mut it = s.chars();
            if let Some(f) = it.next() {
                let f: String = if nc == 'u' { f.to_uppercase().collect() } else { f.to_lowercase().collect() };
                s = f + it.as_str();
            } else {
                *next_case = Some(nc);
            }
        }
        out.push_str(&s);
    };
    while i < chars.len() {
        let c = chars[i];
        if c == '\\' && i + 1 < chars.len() {
            let n = chars[i + 1];
            i += 2;
            match n {
                'u' | 'l' => next_case = Some(n),
                'U' | 'L' => span_case = Some(n),
                'E' => span_case = None,
                'n' => push(&mut out, "\n", &mut next_case, span_case),
                't' => push(&mut out, "\t", &mut next_case, span_case),
                _ => push(&mut out, &n.to_string(), &mut next_case, span_case),
            }
            continue;
        }
        if c == '$' && i + 1 < chars.len() {
            let n = chars[i + 1];
            if n == '&' {
                let v = caps.first().copied().flatten().unwrap_or("");
                push(&mut out, v, &mut next_case, span_case);
                i += 2;
                continue;
            }
            let (digits, consumed) = if n == '{' {
                let mut j = i + 2;
                let mut d = String::new();
                while j < chars.len() && chars[j].is_ascii_digit() {
                    d.push(chars[j]);
                    j += 1;
                }
                if j < chars.len() && chars[j] == '}' && !d.is_empty() { (d, j + 1 - i) } else { (String::new(), 0) }
            } else {
                let mut j = i + 1;
                let mut d = String::new();
                while j < chars.len() && chars[j].is_ascii_digit() {
                    d.push(chars[j]);
                    j += 1;
                }
                (d.clone(), if d.is_empty() { 0 } else { j - i })
            };
            if consumed > 0 {
                let n: usize = digits.parse().unwrap_or(0);
                let v = caps.get(n).copied().flatten().unwrap_or("");
                push(&mut out, v, &mut next_case, span_case);
                i += consumed;
                continue;
            }
            if n.is_ascii_alphabetic() || n == '_' {
                // an undefined variable interpolates as empty
                let mut j = i + 1;
                while j < chars.len() && (chars[j].is_ascii_alphanumeric() || chars[j] == '_') {
                    j += 1;
                }
                i = j;
                continue;
            }
        }
        push(&mut out, &c.to_string(), &mut next_case, span_case);
        i += 1;
    }
    out
}
