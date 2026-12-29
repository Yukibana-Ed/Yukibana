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
    let total_groups = count_groups(&chars);
    let mut groups_so_far = 0usize;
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
                'N' if chars.get(i + 2) != Some(&'{') && !in_class => out.push_str(r"[^\n]"),
                'g' | 'k' => {
                    // \g1 \g{1} \g{-1} \g{name} \k{name} \k'name' -> fancy-regex backrefs
                    let (body, end) = match chars.get(i + 2) {
                        Some('{') => match chars[i + 3..].iter().position(|&c| c == '}') {
                            Some(e) => (chars[i + 3..i + 3 + e].iter().collect::<String>(), i + 4 + e),
                            None => (String::new(), i + 2),
                        },
                        Some('\'') if n == 'k' => match chars[i + 3..].iter().position(|&c| c == '\'') {
                            Some(e) => (chars[i + 3..i + 3 + e].iter().collect::<String>(), i + 4 + e),
                            None => (String::new(), i + 2),
                        },
                        Some(c) if n == 'g' && (c.is_ascii_digit() || *c == '-') => {
                            let e = i + 3 + chars[i + 3..].iter().take_while(|c| c.is_ascii_digit()).count();
                            (chars[i + 2..e].iter().collect::<String>(), e)
                        }
                        _ => (String::new(), i + 2),
                    };
                    if body.is_empty() {
                        out.push('\\');
                        out.push(n);
                        i += 2;
                        continue;
                    }
                    if let Ok(k) = body.parse::<i64>() {
                        let g = if k < 0 { groups_so_far as i64 + 1 + k } else { k };
                        out.push_str(&format!("\\{}", g.max(0)));
                    } else {
                        out.push_str(&format!("\\k<{}>", body));
                    }
                    i = end;
                    continue;
                }
                '0'..='9' => {
                    // \1..\9 (and \10.. up to the group count) are backrefs, else octal
                    let e = i + 1 + chars[i + 1..].iter().take_while(|c| c.is_ascii_digit()).count();
                    let digits: String = chars[i + 1..e].iter().collect();
                    let num: usize = digits.parse().unwrap_or(0);
                    if n != '0' && !in_class && (num < 10 || num <= total_groups) {
                        out.push_str(&format!("\\{}", num));
                        i = e;
                        continue;
                    }
                    let oe = i + 1 + chars[i + 1..].iter().take(3).take_while(|c| c.is_digit(8)).count();
                    let v = u32::from_str_radix(&chars[i + 1..oe].iter().collect::<String>(), 8).unwrap_or(0);
                    out.push_str(&format!("\\x{{{:X}}}", v));
                    i = oe.max(i + 2);
                    continue;
                }
                'o' if chars.get(i + 2) == Some(&'{') => {
                    let e = chars[i + 3..].iter().position(|&c| c == '}').map(|e| i + 3 + e).unwrap_or(chars.len());
                    let v = u32::from_str_radix(&chars[i + 3..e.min(chars.len())].iter().collect::<String>(), 8).unwrap_or(0);
                    out.push_str(&format!("\\x{{{:X}}}", v));
                    i = e + 1;
                    continue;
                }
                'c' if i + 2 < chars.len() => {
                    out.push_str(&format!("\\x{{{:X}}}", (chars[i + 2].to_ascii_uppercase() as u32) ^ 64));
                    i += 3;
                    continue;
                }
                'x' if chars.get(i + 2) != Some(&'{') => {
                    let e = i + 2 + chars[i + 2..].iter().take(2).take_while(|c| c.is_ascii_hexdigit()).count();
                    let v = u32::from_str_radix(&chars[i + 2..e].iter().collect::<String>(), 16).unwrap_or(0);
                    out.push_str(&format!("\\x{{{:X}}}", v));
                    i = e;
                    continue;
                }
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
                    out.push_str(&posix_class(&rest[2..end]).unwrap_or_else(|| rest[..end + 2].to_string()));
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
            '(' if chars.get(i + 1) == Some(&'?') && chars.get(i + 2) == Some(&'^') => {
                // (?^flags: resets to the defaults, then applies flags
                let e = i + 3 + chars[i + 3..].iter().take_while(|c| c.is_ascii_alphabetic()).count();
                let on: String = chars[i + 3..e].iter().filter(|c| "imsx".contains(**c)).collect();
                let off: String = "imsx".chars().filter(|c| !on.contains(*c)).collect();
                out.push_str(&format!("(?{}-{}", on, off));
                i = e;
                continue;
            }
            '(' => {
                if is_capture_open(&chars, i) {
                    groups_so_far += 1;
                }
                out.push('(');
            }
            _ => out.push(c),
        }
        i += 1;
    }
    out
}

/// Does the `(` at `i` open a capture group (plain or named)?
fn is_capture_open(c: &[char], i: usize) -> bool {
    if c.get(i + 1) != Some(&'?') {
        return true;
    }
    matches!((c.get(i + 2), c.get(i + 3)), (Some('<'), Some(x)) if *x != '=' && *x != '!') || matches!(c.get(i + 2), Some('P') | Some('\''))
}

/// The number of capture groups in a Perl pattern (escapes and classes skipped).
fn count_groups(c: &[char]) -> usize {
    let (mut n, mut i, mut cls) = (0, 0, false);
    while i < c.len() {
        match c[i] {
            '\\' => i += 1,
            '[' if !cls => cls = true,
            ']' if cls => cls = false,
            '(' if !cls && is_capture_open(c, i) => n += 1,
            _ => {}
        }
        i += 1;
    }
    n
}

/// A POSIX class (`alpha`, `^alpha`, …) as Perl matches it on Unicode
/// strings, written to go inside a character class.
fn posix_class(name: &str) -> Option<String> {
    let (neg, n) = match name.strip_prefix('^') {
        Some(n) => (true, n),
        None => (false, name),
    };
    let (pos, negs) = match n {
        "alpha" => (r"\p{Alphabetic}", r"\P{Alphabetic}"),
        "upper" => (r"\p{Uppercase}", r"\P{Uppercase}"),
        "lower" => (r"\p{Lowercase}", r"\P{Lowercase}"),
        "digit" => (r"\d", r"\D"),
        "space" => (r"\s", r"\S"),
        "word" => (r"\w", r"\W"),
        "cntrl" => (r"\p{Cc}", r"\P{Cc}"),
        "alnum" => (r"\p{Alphabetic}\d", ""),
        "punct" => (r"\p{P}!-/:-@\[-`\{-~", ""),
        "blank" => (r"\t\p{Zs}", ""),
        "xdigit" => (r"0-9A-Fa-f\x{FF10}-\x{FF19}\x{FF21}-\x{FF26}\x{FF41}-\x{FF46}", ""),
        _ => return None,
    };
    if neg {
        (!negs.is_empty()).then(|| negs.to_string())
    } else {
        Some(pos.to_string())
    }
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

    /// Replace all matches with the result of `f` applied to the match
    /// (Perl `s/re/.../ge`), giving `f` the subject and group spans.
    pub fn replace_all_with_match(&self, s: &str, mut f: impl FnMut(&MatchVars) -> String) -> String {
        let mut out = String::with_capacity(s.len());
        let mut last = 0;
        let mut pos = 0;
        while pos <= s.len() {
            let Ok(Some(c)) = self.re.captures_from_pos(s, pos) else { break };
            let m = c.get(0).expect("group 0");
            let mv = MatchVars { subject: s, groups: (0..c.len()).map(|i| c.get(i).map(|m| (m.start(), m.end()))).collect() };
            out.push_str(&s[last..m.start()]);
            out.push_str(&f(&mv));
            last = m.end();
            if m.end() == m.start() {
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

/// The match a replacement is evaluated for: the subject and the byte
/// spans of group 0 (the whole match) and the capture groups.
pub struct MatchVars<'a> {
    pub subject: &'a str,
    pub groups: Vec<Option<(usize, usize)>>,
}

impl MatchVars<'_> {
    fn group(&self, n: usize) -> &str {
        self.groups.get(n).copied().flatten().map(|(a, b)| &self.subject[a..b]).unwrap_or("")
    }
    fn char_off(&self, b: usize) -> usize {
        self.subject[..b].chars().count()
    }
    /// `$-[n]` (`end` false) or `$+[n]` (`end` true), in characters.
    fn offset(&self, n: i64, end: bool) -> String {
        let len = self.groups.len() as i64;
        let n = if n < 0 { n + len } else { n };
        if n < 0 || n >= len {
            return String::new();
        }
        match self.groups[n as usize] {
            Some((a, b)) => self.char_off(if end { b } else { a }).to_string(),
            None => String::new(),
        }
    }
    fn offsets(&self, end: bool) -> String {
        // "@-" / "@+": up to the last matched group, joined with an empty $"
        let last = self.groups.iter().rposition(Option::is_some).unwrap_or(0);
        (0..=last).map(|i| self.offset(i as i64, end)).collect()
    }
}

fn apply_mod(m: char, s: &str) -> String {
    match m {
        'U' => crate::unicode::uc(s),
        'L' => crate::unicode::lc(s),
        'F' => crate::unicode::fc(s),
        _ => quotemeta(s),
    }
}

fn case_first(m: char, s: &str) -> String {
    let mut it = s.chars();
    match it.next() {
        Some(f) => {
            let f = f.to_string();
            let f = if m == 'u' { crate::unicode::ucfirst(&f) } else { crate::unicode::lc(&f) };
            f + it.as_str()
        }
        None => String::new(),
    }
}

/// The index after the bracket matching the one at `i` (`[` or `{`).
fn skip_brackets(c: &[char], i: usize) -> Result<usize, String> {
    let (o, cl) = if c[i] == '[' { ('[', ']') } else { ('{', '}') };
    let mut depth = 0;
    let mut j = i;
    while j < c.len() {
        if c[j] == '\\' {
            j += 2;
            continue;
        }
        if c[j] == o {
            depth += 1;
        } else if c[j] == cl {
            depth -= 1;
            if depth == 0 {
                return Ok(j + 1);
            }
        }
        j += 1;
    }
    Err(format!("Missing right curly or square bracket at (eval 1) line 1, at end of line"))
}

fn is_ident_start(c: char) -> bool {
    c.is_alphabetic() || c == '_'
}

fn is_ident_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

/// Read an identifier with `::` package separators from `i`; returns its end.
fn scan_ident(c: &[char], mut i: usize) -> usize {
    loop {
        if i < c.len() && is_ident_char(c[i]) {
            i += 1;
        } else if i + 1 < c.len() && c[i] == ':' && c[i + 1] == ':' {
            i += 2;
        } else if i + 1 < c.len() && c[i] == '\'' && is_ident_start(c[i + 1]) && i > 0 && is_ident_char(c[i - 1]) {
            // old package separator: $a'b
            i += 1;
        } else {
            return i;
        }
    }
}

/// Subscripts after an interpolated variable (`[..]`, `{..}`, `->[..]`,
/// `->{..}`): returns the end and the text of the first `[..]` subscript.
fn scan_subscripts(c: &[char], mut i: usize) -> Result<(usize, Option<String>), String> {
    let mut first: Option<String> = None;
    let mut any = false;
    loop {
        let j = if i + 2 < c.len() && c[i] == '-' && c[i + 1] == '>' && (c[i + 2] == '[' || c[i + 2] == '{') { i + 2 } else { i };
        if j < c.len() && (c[j] == '[' || c[j] == '{') {
            let e = skip_brackets(c, j)?;
            if !any && c[j] == '[' && j == i {
                first = Some(c[j + 1..e - 1].iter().collect());
            }
            any = true;
            i = e;
        } else {
            return Ok((i, if any { first.or(Some(String::from("\u{0}hash"))) } else { None }));
        }
    }
}

/// Evaluate a Perl double-quoted string (`reval(qq{"$r"})` in biber's
/// `ireplace`) for one match, as Perl 5 does inside biber's Safe
/// compartment: backslash escapes (`\t \n \x{..} \N{U+..} \0 \o{} \c?`),
/// case modifiers (`\u \l \U \L \F \Q \E`), the match variables (`$1`,
/// `${1}`, `$&`, `` $` ``, `$'`, `$+`, `$-[n]`, `$+[n]`, `@-`, `@+`) and
/// other variables, which are undefined there and interpolate as empty
/// (`$x`, `@x`, `$x[0]`, `$1{a}`).
///
/// Returns `Err(message)` where Perl fails to compile the string (an
/// unescaped `"`, a final `$`, a trailing backslash, `\N{name}`).
pub fn interpolate_perl_dq(tmpl: &str, m: &MatchVars) -> Result<String, String> {
    let c: Vec<char> = tmpl.chars().collect();
    let mut out = String::new();
    let mut stack: Vec<char> = Vec::new();
    let mut pending: Option<(char, bool)> = None;
    let mut last_lu = false;
    let emit = |out: &mut String, text: &str, stack: &[char], pending: &mut Option<(char, bool)>| {
        if text.is_empty() {
            return;
        }
        let mut s = text.to_string();
        if let Some((pc, false)) = *pending {
            s = case_first(pc, &s);
        }
        for md in stack.iter().rev() {
            s = apply_mod(*md, &s);
        }
        if let Some((pc, true)) = *pending {
            s = case_first(pc, &s);
        }
        *pending = None;
        out.push_str(&s);
    };
    let mut i = 0;
    while i < c.len() {
        let ch = c[i];
        let was_lu = last_lu;
        last_lu = false;
        if ch == '"' {
            return Err("Can't find string terminator '\"' anywhere before EOF at (eval 1) line 1.".into());
        }
        if ch == '\\' {
            let Some(&n) = c.get(i + 1) else {
                return Err("Can't find string terminator '\"' anywhere before EOF at (eval 1) line 1.".into());
            };
            i += 2;
            let lit: String = match n {
                'u' | 'l' => {
                    let next_lu = i + 1 < c.len() && c[i] == '\\' && (c[i + 1] == 'L' || c[i + 1] == 'U');
                    pending = Some((n, next_lu || was_lu));
                    continue;
                }
                'U' | 'L' | 'F' => {
                    while stack.iter().any(|x| matches!(x, 'U' | 'L' | 'F')) {
                        stack.pop();
                    }
                    stack.push(n);
                    last_lu = n != 'F';
                    if let Some((pc, _)) = pending {
                        pending = Some((pc, true));
                    }
                    continue;
                }
                'Q' => {
                    stack.push('Q');
                    continue;
                }
                'E' => {
                    stack.pop();
                    continue;
                }
                't' => "\t".into(),
                'n' => "\n".into(),
                'r' => "\r".into(),
                'f' => "\x0C".into(),
                'b' => "\x08".into(),
                'a' => "\x07".into(),
                'e' => "\x1B".into(),
                '0'..='7' => {
                    let mut v = n.to_digit(8).unwrap_or(0);
                    let mut k = 0;
                    while k < 2 && i < c.len() && c[i].is_digit(8) {
                        v = v * 8 + c[i].to_digit(8).unwrap_or(0);
                        i += 1;
                        k += 1;
                    }
                    char::from_u32(v).map(String::from).unwrap_or_default()
                }
                'o' if c.get(i) == Some(&'{') => {
                    let e = c[i..].iter().position(|&x| x == '}').map(|p| i + p).ok_or("Missing right brace on \\o{")?;
                    let digits: String = c[i + 1..e].iter().filter(|x| **x != '_').take_while(|x| x.is_digit(8)).collect();
                    if c[i + 1..e].is_empty() {
                        return Err("Empty \\o{} at (eval 1) line 1, within string".into());
                    }
                    i = e + 1;
                    char::from_u32(u32::from_str_radix(&digits, 8).unwrap_or(0)).map(String::from).unwrap_or_default()
                }
                'x' => {
                    if c.get(i) == Some(&'{') {
                        let e = c[i..].iter().position(|&x| x == '}').map(|p| i + p).ok_or("Missing right brace on \\x{}")?;
                        let digits: String = c[i + 1..e].iter().filter(|x| **x != '_' && **x != ' ').take_while(|x| x.is_ascii_hexdigit()).collect();
                        i = e + 1;
                        char::from_u32(u32::from_str_radix(&digits, 16).unwrap_or(0)).map(String::from).unwrap_or_default()
                    } else {
                        let mut v = 0;
                        let mut k = 0;
                        while k < 2 && i < c.len() && c[i].is_ascii_hexdigit() {
                            v = v * 16 + c[i].to_digit(16).unwrap_or(0);
                            i += 1;
                            k += 1;
                        }
                        char::from_u32(v).map(String::from).unwrap_or_default()
                    }
                }
                'c' => {
                    let Some(&x) = c.get(i) else { return Err("Missing control char name in \\c".into()) };
                    i += 1;
                    char::from_u32((x.to_ascii_uppercase() as u32) ^ 64).map(String::from).unwrap_or_default()
                }
                'N' if c.get(i) == Some(&'{') => {
                    let e = c[i..].iter().position(|&x| x == '}').map(|p| i + p).ok_or("Missing right brace on \\N{}")?;
                    let name: String = c[i + 1..e].iter().collect();
                    i = e + 1;
                    match name.strip_prefix("U+").and_then(|h| u32::from_str_radix(&h.replace('_', ""), 16).ok()).and_then(char::from_u32) {
                        Some(x) => x.to_string(),
                        None => return Err("'require' trapped by operation mask at (eval 1) line 1.".into()),
                    }
                }
                x => x.to_string(),
            };
            emit(&mut out, &lit, &stack, &mut pending);
            continue;
        }
        if ch == '$' {
            let mut j = i + 1;
            while j < c.len() && c[j] == ' ' {
                j += 1;
            }
            let final_err = || Err::<String, String>("Final $ should be \\$ or $name at (eval 1) line 1, within string".into());
            let Some(&n) = c.get(j) else { return final_err() };
            // (value, end, array name for an element subscript)
            let (val, end, arr): (String, usize, Option<char>) = if n.is_ascii_digit() {
                let e = j + c[j..].iter().take_while(|x| x.is_ascii_digit()).count();
                let d: String = c[j..e].iter().collect();
                let v = if d == "0" { String::new() } else { d.parse::<usize>().map(|g| m.group(g).to_string()).unwrap_or_default() };
                (v, e, None)
            } else if n == '{' {
                let e = skip_brackets(&c, j)?;
                let inner: String = c[j + 1..e - 1].iter().collect();
                let inner = inner.trim();
                let v = if !inner.is_empty() && inner.chars().all(|x| x.is_ascii_digit()) { inner.parse::<usize>().map(|g| m.group(g).to_string()).unwrap_or_default() } else { String::new() };
                (v, e, None)
            } else if n == '&' {
                (m.group(0).to_string(), j + 1, None)
            } else if n == '`' {
                let a = m.groups.first().copied().flatten().map(|g| g.0).unwrap_or(0);
                (m.subject[..a].to_string(), j + 1, None)
            } else if n == '\'' {
                let b = m.groups.first().copied().flatten().map(|g| g.1).unwrap_or(m.subject.len());
                (m.subject[b..].to_string(), j + 1, None)
            } else if n == '+' {
                let last = m.groups.iter().skip(1).rposition(Option::is_some).map(|p| p + 1);
                (last.map(|g| m.group(g).to_string()).unwrap_or_default(), j + 1, Some('+'))
            } else if n == '-' {
                ("0".into(), j + 1, Some('-'))
            } else if n == ';' {
                ("\x1C".into(), j + 1, None)
            } else if n == '"' {
                return final_err();
            } else if n == '#' {
                if c.get(j + 1).is_some_and(|x| is_ident_start(*x)) {
                    ("-1".into(), scan_ident(&c, j + 1), None)
                } else {
                    return Err("$# is no longer supported as of Perl 5.30 at (eval 1) line 1.".into());
                }
            } else if n == '$' {
                if c.get(j + 1).is_some_and(|x| is_ident_start(*x) || *x == '{') {
                    (String::new(), scan_ident(&c, j + 1), None)
                } else {
                    (std::process::id().to_string(), j + 1, None)
                }
            } else if is_ident_start(n) || (n == ':' && c.get(j + 1) == Some(&':')) {
                (String::new(), scan_ident(&c, j), None)
            } else if matches!(n, '%' | '|' | '?' | '^') {
                ("0".into(), j + 1, None)
            } else if n == '=' {
                ("60".into(), j + 1, None)
            } else if matches!(n, ',' | '/' | '\\' | '!' | '@' | '.' | '(' | ')' | '<' | '>' | '[' | ']' | '~' | '*' | ':' | '0') {
                (String::new(), j + 1, None)
            } else {
                // `$` before something that names no variable stays literal
                ("$".into(), i + 1, None)
            };
            if arr.is_some() && c.get(end) == Some(&'{') {
                // %+ and %- need Tie::Hash::NamedCapture, which Safe refuses to load
                return Err("'require' trapped by operation mask at (eval 1) line 1.".into());
            }
            let (end, sub) = if val == "$" && end == i + 1 { (end, None) } else { scan_subscripts(&c, end)? };
            let v = match (sub, arr) {
                (None, _) => val,
                (Some(idx), Some(a)) if !idx.starts_with('\u{0}') => match idx.trim().parse::<i64>() {
                    Ok(k) => m.offset(k, a == '+'),
                    Err(_) => String::new(),
                },
                (Some(_), _) => String::new(),
            };
            emit(&mut out, &v, &stack, &mut pending);
            i = end;
            continue;
        }
        if ch == '@' {
            let n = c.get(i + 1).copied();
            match n {
                Some('-') | Some('+') => {
                    let (end, sub) = scan_subscripts(&c, i + 2)?;
                    let v = if sub.is_some() { String::new() } else { m.offsets(n == Some('+')) };
                    emit(&mut out, &v, &stack, &mut pending);
                    i = end;
                    continue;
                }
                Some(x) if is_ident_start(x) || x.is_ascii_digit() || (x == ':' && c.get(i + 2) == Some(&':')) => {
                    let e = if x.is_ascii_digit() { i + 1 + c[i + 1..].iter().take_while(|x| x.is_ascii_digit()).count() } else { scan_ident(&c, i + 1) };
                    let (end, _) = scan_subscripts(&c, e)?;
                    i = end;
                    continue;
                }
                Some('{') => {
                    let e = skip_brackets(&c, i + 1)?;
                    let inner: String = c[i + 2..e - 1].iter().collect();
                    // "@{[ ... ]}": only a literal list is supported
                    let t = inner.trim();
                    let v = t.strip_prefix('[').and_then(|t| t.strip_suffix(']')).map(|t| t.trim().trim_matches(['\'', '"']).to_string()).unwrap_or_default();
                    emit(&mut out, &v, &stack, &mut pending);
                    i = e;
                    continue;
                }
                _ => {}
            }
        }
        let mut buf = [0u8; 4];
        emit(&mut out, ch.encode_utf8(&mut buf), &stack, &mut pending);
        i += 1;
    }
    Ok(out)
}

#[cfg(test)]
mod perl_syntax_tests {
    use super::{MatchVars, PerlRegex, interpolate_perl_dq};

    fn subst(p: &str, ci: bool, r: &str, s: &str) -> String {
        PerlRegex::with_flags(p, ci).expect("compiles").replace_all_with_match(s, |m: &MatchVars| interpolate_perl_dq(r, m).unwrap_or_else(|_| "ERR".into()))
    }

    #[test]
    fn perl_classes_and_escapes() {
        assert_eq!(subst("[[:alpha:]]+", false, "<$&>", "of Über"), "<of> <Über>");
        assert_eq!(subst("[[:upper:]]", false, "<$&>", "Äa"), "<Ä>a");
        assert_eq!(subst(r"\N", false, "<$&>", "a\nb"), "<a>\n<b>");
        assert_eq!(subst(r"\101", false, "<$&>", "BAB"), "B<A>B");
        assert_eq!(subst(r"(\w)\g1", false, "<$&>", "abba"), "a<bb>a");
        assert_eq!(subst(r"(\w)\g{-1}", false, "<$&>", "abba"), "a<bb>a");
        assert_eq!(subst(r"(?^i:A)", false, "<$&>", "aA"), "<a><A>");
        assert_eq!(subst(r"\cA", false, "<$&>", "x\u{1}"), "x<\u{1}>");
    }

    #[test]
    fn perl_dq_replacements() {
        assert_eq!(subst(r"^(Hello)\s(World)$", false, r"\x{263A}\101\Q$1.\E", "Hello World"), "☺AHello\\.");
        assert_eq!(subst(r"^(Hello)\s(World)$", false, r"a@b.com $x[0]$1{a}$2", "Hello World"), "a.com World");
        assert_eq!(subst(r"^(Hello)\s(World)$", false, r"$-[2]/$+[0] @+ $+", "Hello World"), "6/11 11511 World");
        assert_eq!(subst(r"^(Hello)\s(World)$", false, r"\u\L$1$2 \Ua\lBC", "Hello World"), "Helloworld ABC");
        assert_eq!(subst(r"^(Hello)\s(World)$", false, "q\"x", "Hello World"), "ERR");
        assert_eq!(subst(r"^(Hello)\s(World)$", false, "$", "Hello World"), "ERR");
    }
}
