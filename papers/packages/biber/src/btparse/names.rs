//! Name and list splitting (`names.c`) and single-part name formatting
//! (`format_name.c`) from btparse.

use super::{ErrClass, Errors};
use crate::unicode::{bt_grapheme_len, bt_islower};

/// The four BibTeX name parts, in `bt_namepart` order.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NamePart {
    First = 0,
    Von = 1,
    Last = 2,
    Jr = 3,
}

/// A split name: for each part, its tokens (`None` for an empty token from
/// consecutive commas), or no part at all.
#[derive(Debug, Clone, Default)]
pub struct SplitName {
    pub parts: [Option<Vec<Option<String>>>; 4],
}

struct Loc<'a> {
    errs: &'a mut Errors,
    filename: Option<&'a str>,
    line: i64,
    num: i64,
}

impl Loc<'_> {
    fn warn(&mut self, msg: &str) {
        self.errs.report(ErrClass::Content, self.filename, self.line, Some("name"), self.num, msg.to_string());
    }
}

fn update_depth(c: u8, depth: &mut i32, loc: &mut Loc) {
    if c == b'{' {
        *depth += 1;
    } else if c == b'}' {
        if *depth > 0 {
            *depth -= 1;
        } else {
            loc.warn("unmatched '}' (ignoring)");
        }
    }
}

/// `bt_split_list`: split `string` at `delim` (lowercase, matched
/// case-insensitively in ASCII) at brace depth 0 when surrounded by spaces.
/// Empty items are `None` and reported as "empty <description>".
/// Returns an empty list for an empty string.
pub fn split_list(errs: &mut Errors, string: &str, delim: &str, filename: Option<&str>, line: i64, description: &str) -> Vec<Option<String>> {
    let s = string.as_bytes();
    let d = delim.as_bytes();
    if s.is_empty() || d.is_empty() {
        return Vec::new();
    }
    let mut loc = Loc { errs, filename, line, num: 0 };
    let (mut depth, mut i, mut j) = (0i32, 0usize, 0usize);
    let mut inword = true;
    let mut start = vec![0usize];
    let mut stop: Vec<isize> = Vec::new();
    while i < s.len() {
        if depth == 0 && !inword && s[i].to_ascii_lowercase() == d[j] {
            j += 1;
            i += 1;
            if j == d.len() && s.get(i) == Some(&b' ') {
                stop.push(i as isize - d.len() as isize - 1);
                i += 1;
                start.push(i);
                j = 0;
            }
            // C keeps matching from j; the delimiter can't be overrun because
            // the next comparison reads delim[j] with j == len (NUL) and fails
            if j == d.len() {
                j = 0;
                // fallthrough emulation: C compares string[i] with NUL (never
                // equal), taking the else branch on the next iteration
                if i < s.len() {
                    update_depth(s[i], &mut depth, &mut loc);
                    inword = s[i] != b' ';
                    i += 1;
                }
            }
        } else {
            update_depth(s[i], &mut depth, &mut loc);
            inword = s[i] != b' ';
            i += 1;
            j = 0;
        }
    }
    if depth != 0 {
        loc.warn("unmatched '{' (ignoring)");
    }
    stop.push(s.len() as isize);
    let mut out = Vec::with_capacity(start.len());
    for (k, (&st, &sp)) in start.iter().zip(stop.iter()).enumerate() {
        if sp > st as isize {
            out.push(Some(String::from_utf8_lossy(&s[st..sp as usize]).into_owned()));
        } else {
            out.push(None);
            loc.errs.report(ErrClass::Content, filename, line, Some(description), k as i64 + 1, format!("empty {}", description));
        }
    }
    out
}

fn is_space(c: u8) -> bool {
    matches!(c, b' ' | b'\t' | b'\n' | b'\r' | 0x0c | 0x0b)
}

/// find_commas: returns the cleaned name and the number of commas.
fn find_commas(loc: &mut Loc, name: &[u8], max_commas: usize) -> (Vec<u8>, usize) {
    let mut out: Vec<u8> = Vec::with_capacity(name.len());
    let mut depth = 0;
    let mut num_commas = 0usize;
    let mut last_ws = false;
    let mut warned = false;
    for &c0 in name {
        let mut c = c0;
        update_depth(c, &mut depth, loc);
        if depth == 0 && c == b',' {
            num_commas += 1;
            if num_commas > max_commas {
                if !warned {
                    loc.warn("too many commas in name (removing extras)");
                    warned = true;
                }
                c = b' ';
            }
            if last_ws && !out.is_empty() {
                out.pop();
            } else {
                last_ws = true;
            }
        } else if is_space(c) {
            if last_ws {
                continue;
            }
            last_ws = true;
        } else {
            last_ws = false;
        }
        out.push(c);
    }
    if depth != 0 {
        loc.warn("unmatched '{' (ignoring)");
    }
    if num_commas == 0 {
        return (out, 0);
    }
    if out.last() == Some(&b',') {
        loc.warn("comma(s) at end of name (removing)");
        while out.last() == Some(&b',') {
            out.pop();
            num_commas = num_commas.saturating_sub(1);
        }
    }
    (out, num_commas.min(max_commas))
}

/// find_tokens: tokens (None = empty) and the token index before each comma.
fn find_tokens(name: &[u8], loc: &mut Loc) -> (Vec<Option<(usize, usize)>>, Vec<isize>) {
    let mut toks: Vec<Option<(usize, usize)>> = Vec::new();
    let mut comma_token: Vec<isize> = Vec::new();
    let mut in_boundary = true;
    let mut depth = 0;
    let mut cur_start: Option<usize> = None;
    let len = name.len();
    let mut i = 0;
    // token ends are where a NUL is written (a boundary char) or the end
    while i < len {
        if depth == 0 && in_boundary {
            toks.push(Some((i, len)));
            cur_start = Some(toks.len() - 1);
        }
        let c = name[i];
        if depth == 0 && (c == b' ' || c == b',') {
            if c == b',' && comma_token.len() < 2 {
                comma_token.push(toks.len() as isize - 1);
            }
            if in_boundary {
                if let Some(last) = toks.last_mut() {
                    *last = None;
                }
            } else if let Some(ti) = cur_start {
                if let Some(Some((s, _))) = toks.get(ti).cloned() {
                    toks[ti] = Some((s, i));
                }
            }
            in_boundary = true;
            // C writes NUL here, so update_depth sees 0
            i += 1;
            continue;
        } else {
            in_boundary = false;
        }
        update_depth(c, &mut depth, loc);
        i += 1;
    }
    if depth != 0 {
        loc.warn("unmatched '{' (ignoring)");
    }
    // a token not closed by a boundary runs to the first NUL after its start
    let mut fixed = Vec::with_capacity(toks.len());
    for t in toks {
        fixed.push(t.map(|(s, e)| {
            let mut end = e;
            if end == len {
                // find the next boundary written as NUL: boundaries only at depth 0,
                // which we recorded already; so it runs to the end
                end = len;
            }
            (s, end)
        }));
    }
    (fixed, comma_token)
}

fn find_lc_tokens(tokens: &[Option<String>]) -> (isize, isize) {
    let (mut first, mut last) = (-1isize, -1isize);
    let mut i = 0;
    while i < tokens.len() {
        if first == -1 && tokens[i].as_deref().is_some_and(bt_islower) {
            first = i as isize;
            i += 1;
            while i < tokens.len() && tokens[i].as_deref().is_some_and(bt_islower) {
                i += 1;
            }
            last = i as isize - 1;
        } else {
            i += 1;
        }
    }
    (first, last)
}

fn range(tokens: &[Option<String>], r: [isize; 2]) -> Option<Vec<Option<String>>> {
    let n = r[1] - r[0] + 1;
    if n <= 0 || r[0] < 0 || r[1] >= tokens.len() as isize {
        None
    } else {
        Some(tokens[r[0] as usize..=r[1] as usize].to_vec())
    }
}

/// `bt_split_name`: split one name into first/von/last/jr by the BibTeX
/// rules, reporting problems as content warnings ("name N").
pub fn split_name(errs: &mut Errors, string: &str, filename: Option<&str>, line: i64, name_num: i64) -> SplitName {
    let mut sn = SplitName::default();
    if string.is_empty() {
        return sn;
    }
    let mut loc = Loc { errs, filename, line, num: name_num };
    let (name, mut num_commas) = find_commas(&mut loc, string.as_bytes(), 2);
    if name.is_empty() {
        return sn;
    }
    let (toks, comma_token) = find_tokens(&name, &mut loc);
    if (comma_token.len()) < num_commas {
        num_commas = comma_token.len();
    }
    let tokens: Vec<Option<String>> = toks.iter().map(|t| t.map(|(s, e)| String::from_utf8_lossy(&name[s..e]).into_owned())).collect();
    let (first_lc, mut last_lc) = find_lc_tokens(&tokens);
    if tokens.is_empty() {
        return sn;
    }
    let end = tokens.len() as isize - 1;
    let (first_t, von_t, last_t, jr_t);
    if num_commas == 0 {
        if first_lc > -1 {
            first_t = [0, first_lc - 1];
            if last_lc == end {
                last_lc -= 1;
            }
            von_t = [first_lc, last_lc];
            last_t = [last_lc + 1, end];
        } else {
            von_t = [0, -1];
            first_t = [0, end - 1];
            last_t = [end, end];
        }
        jr_t = [0, -1];
    } else {
        if first_lc == 0 {
            if last_lc == comma_token[0] {
                last_lc -= 1;
            }
            von_t = [first_lc, last_lc];
        } else {
            von_t = [0, -1];
        }
        last_t = [von_t[1] + 1, comma_token[0]];
        if num_commas == 1 {
            first_t = [comma_token[0] + 1, end];
            jr_t = [0, -1];
        } else {
            jr_t = [comma_token[0] + 1, comma_token[1]];
            first_t = [comma_token[1] + 1, end];
        }
    }
    sn.parts[NamePart::First as usize] = range(&tokens, first_t);
    sn.parts[NamePart::Von as usize] = range(&tokens, von_t);
    sn.parts[NamePart::Last as usize] = range(&tokens, last_t);
    sn.parts[NamePart::Jr as usize] = range(&tokens, jr_t);
    for p in sn.parts.iter_mut() {
        if p.as_ref().is_some_and(|v| v.iter().all(|t| t.is_none())) {
            *p = None;
        }
    }
    if sn.parts[NamePart::Last as usize].is_none() {
        loc.warn("name has no last name");
    }
    sn
}

/// Virtual length of a token: graphemes outside `{\...}` specials, plus one
/// per special (format_name.c string_length).
fn string_length(s: &str) -> usize {
    let b = s.as_bytes();
    let (mut len, mut depth, mut glen) = (0usize, 0i32, 0usize);
    let mut in_special = false;
    for i in 0..b.len() {
        match b[i] {
            b'{' => {
                if depth == 0 && b.get(i + 1) == Some(&b'\\') {
                    in_special = true;
                }
                depth += 1;
            }
            b'}' => {
                if depth == 1 && in_special {
                    in_special = false;
                    len += 1;
                }
                depth -= 1;
            }
            _ => {
                if !in_special {
                    if glen == 0 {
                        glen = bt_grapheme_len(&b[i..]);
                    }
                    if glen == 1 {
                        len += 1;
                        glen = 0;
                    } else if glen > 1 {
                        glen -= 1;
                    }
                }
            }
        }
    }
    len
}

/// Format one name part as biber does with `NameFormat->new('<p>', 0)` and
/// `set_options(part, 0, BTJ_MAYTIE, BTJ_NOTHING)`: the tokens joined by
/// "~" or " " (a tie after a short first token and before the last).
/// Returns "" for an absent part.
pub fn format_name_part(name: &SplitName, part: NamePart) -> String {
    let Some(toks) = &name.parts[part as usize] else { return String::new() };
    let n = toks.len();
    let mut out = String::new();
    let mut vlen: usize = 0;
    for (j, t) in toks.iter().enumerate() {
        let Some(t) = t else { continue };
        out.push_str(t);
        vlen = string_length(t);
        if j + 1 < n {
            let tie = n > 1 && ((j == 0 && vlen < 3) || j == n - 2);
            out.push(if tie { '~' } else { ' ' });
        }
    }
    let _ = vlen;
    out
}
