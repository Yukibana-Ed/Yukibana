//! Lexer, parser and post-processing: a line-by-line port of btparse's
//! `parser.c`, `postprocess.c` and `macros.c` (Text::BibTeX 1.00).

use crate::fxhash::HashMap;

use super::{BtEntry, BtError, ErrClass, Errors, MetaType, TmpCopy};
use crate::unicode::{bt_casefold, bt_lowercase};

const MAX_BAD_TEXT: usize = 200;

/// The macro (@string) table. Keys are case-folded macro names; a value of
/// `None` is a macro defined from an undefined macro.
///
/// biber uses one global table for a whole run (Text::BibTeX's default), so
/// definitions persist across files.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Macros {
    map: HashMap<String, Option<String>>,
}

impl Macros {
    /// A table with Text::BibTeX's predefined month macros (`jan` -> `January`).
    pub fn with_months() -> Self {
        let mut m = Macros::default();
        for month in ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"] {
            let mut uc = month[..1].to_uppercase();
            uc.push_str(&month[1..]);
            m.map.insert(month[..3].to_string(), Some(uc));
        }
        m
    }

    /// `bt_add_macro_text`: define or redefine a macro, reporting a redefinition
    /// as a content warning when `errs` is given.
    pub fn add(&mut self, errs: Option<&mut Errors>, name: &str, text: Option<String>, filename: Option<&str>, line: i64) {
        let key = bt_casefold(name);
        if let Some(slot) = self.map.get_mut(&key) {
            if let Some(errs) = errs {
                errs.report(ErrClass::Content, filename, line, None, -1, format!("overriding existing definition of macro \"{}\"", name));
            }
            *slot = text;
            return;
        }
        self.map.insert(key, text);
    }

    /// `bt_macro_text`: the text of a macro, reporting an undefined macro.
    pub fn text(&self, errs: &mut Errors, name: &str, filename: Option<&str>, line: i64) -> Option<String> {
        match self.map.get(&bt_casefold(name)) {
            Some(t) => t.clone(),
            None => {
                errs.report(ErrClass::Content, filename, line, None, -1, format!("undefined macro \"{}\"", name));
                None
            }
        }
    }

    /// `bt_macro_text` without reporting: the text of a defined macro.
    pub fn get(&self, name: &str) -> Option<&str> {
        self.map.get(&bt_casefold(name)).and_then(|t| t.as_deref())
    }

    /// `bt_macro_length`: the length of a macro's text (0 when undefined).
    pub fn length(&self, name: &str) -> usize {
        self.get(name).map_or(0, str::len)
    }

    /// Whether a macro is defined.
    pub fn is_defined(&self, name: &str) -> bool {
        self.map.contains_key(&bt_casefold(name))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LexMode {
    Start,
    Entry,
    String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EState {
    TopLevel,
    AfterAt,
    AfterType,
    InComment,
    InEntry,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Tok {
    Eof,
    At,
    Name,
    Number,
    LBrace,
    RBrace,
    EntryOpen,
    EntryClose,
    Equals,
    Hash,
    Comma,
    String,
    Quote,
}

fn tokset(t: Tok) -> u32 {
    1u32 << (t as u32)
}

fn token_name(t: Tok) -> &'static str {
    match t {
        Tok::At => "\"@\"",
        Tok::Name => "name (entry type, key, field, or macro name)",
        Tok::Number => "number",
        Tok::LBrace => "left brace (\"{\")",
        Tok::RBrace => "right brace (\"}\")",
        Tok::EntryOpen => "start of entry (\"{\" or \"(\")",
        Tok::EntryClose => "end of entry (\"}\" or \")\")",
        Tok::Equals => "\"=\"",
        Tok::Hash => "\"#\"",
        Tok::Comma => "\",\"",
        Tok::String => "quoted string ({...} or \"...\")",
        _ => "token",
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NodeType {
    String,
    Number,
    Macro,
}

#[derive(Debug, Clone)]
struct SimpleValue {
    nodetype: NodeType,
    text: Option<String>,
    line: i64,
}

#[derive(Debug, Clone)]
struct FieldNode {
    name: String,
    line: i64,
    values: Vec<SimpleValue>,
}

#[derive(Debug)]
struct EntryAst {
    metatype: MetaType,
    etype: String,
    line: i64,
    key: Option<String>,
    fields: Vec<FieldNode>,
    /// The value of a @preamble or @comment
    value: Vec<SimpleValue>,
}

fn isin(set: &[u8], c: i32) -> bool {
    c > 0 && set.contains(&(c as u8))
}

fn is_digit(c: i32) -> bool {
    (b'0' as i32..=b'9' as i32).contains(&c)
}

fn is_name_char(c: i32) -> bool {
    if c >= 0x80 {
        return true;
    }
    if c <= 32 || c == 127 {
        return false;
    }
    !b"\"#%'(),={}\\".contains(&(c as u8))
}

fn is_invalid_entry_char(c: i32) -> bool {
    (c >= 0 && c < 32 && c != b'\t' as i32 && c != b'\n' as i32 && c != b'\r' as i32) || c == b'\'' as i32 || c == b'\\' as i32 || c == 127
}

fn utf8_len(b: &[u8]) -> usize {
    // Valid UTF-8 is guaranteed by the caller (input is a Rust str)
    let c = b[0];
    if c < 0x80 {
        1
    } else if c >= 0xF0 {
        4.min(b.len())
    } else if c >= 0xE0 {
        3.min(b.len())
    } else {
        2.min(b.len())
    }
}

struct Parser<'a> {
    buf: &'a [u8],
    pos: usize,
    filename: String,
    line: i64,
    mode: LexMode,
    state: EState,
    entry_opener: u8,
    metatype: MetaType,
    junk_count: i64,
    string_opener: u8,
    brace_depth: i32,
    paren_depth: i32,
    string_start: i64,
    apparent_runaway: bool,
    bad_utf8_line: i64,
    have_tok: bool,
    tok: Tok,
    text: Vec<u8>,
    tok_line: i64,
    tok_start_line: i64,
    tok_pos: usize,
    bail: bool,
    entries: i64,
    attempts: i64,
    errs: Errors,
    /// Text::BibTeX 0.x reading a temporary copy in this form: junk counts
    /// its bytes, not characters.
    copy: Option<TmpCopy>,
}

impl<'a> Parser<'a> {
    fn new(buf: &'a [u8], filename: &str, copy: Option<TmpCopy>) -> Self {
        Parser {
            copy,
            buf,
            pos: 0,
            filename: filename.to_string(),
            line: 1,
            mode: LexMode::Start,
            state: EState::TopLevel,
            entry_opener: 0,
            metatype: MetaType::Unknown,
            junk_count: 0,
            string_opener: 0,
            brace_depth: 0,
            paren_depth: 0,
            string_start: -1,
            apparent_runaway: false,
            bad_utf8_line: 0,
            have_tok: false,
            tok: Tok::Eof,
            text: Vec::new(),
            tok_line: 0,
            tok_start_line: 0,
            tok_pos: 0,
            bail: false,
            entries: 0,
            attempts: 0,
            errs: Errors::default(),
        }
    }

    fn peek(&self, k: usize) -> i32 {
        match self.buf.get(self.pos + k) {
            Some(&b) => b as i32,
            None => -1,
        }
    }

    fn cur(&self) -> i32 {
        self.peek(0)
    }

    fn lex_report(&mut self, class: ErrClass, msg: String) {
        let f = self.filename.clone();
        self.errs.report(class, Some(&f), self.line, None, -1, msg);
    }

    fn lexical_warning(&mut self, msg: &str) {
        self.lex_report(ErrClass::LexWarn, msg.to_string());
    }

    fn lexical_error(&mut self, msg: &str) {
        self.lex_report(ErrClass::LexErr, msg.to_string());
    }

    /// Copy one character to the token text (if `out`), returning bytes consumed.
    fn take_char(&mut self, out: bool) -> usize {
        let c = self.cur();
        if c < 0 {
            return 0;
        }
        if c < 0x80 && c != 0 {
            if out {
                self.text.push(c as u8);
            }
            self.pos += 1;
            return 1;
        }
        if c == 0 {
            if out {
                self.text.extend_from_slice("\u{FFFD}".as_bytes());
            }
            if self.bad_utf8_line != self.line {
                self.lexical_warning("invalid UTF-8 byte sequence (replaced with U+FFFD)");
                self.bad_utf8_line = self.line;
            }
            self.pos += 1;
            return 1;
        }
        let len = utf8_len(&self.buf[self.pos..]);
        if out {
            self.text.extend_from_slice(&self.buf[self.pos..self.pos + len]);
        }
        self.pos += len;
        len
    }

    fn initialize_lexer_state(&mut self) {
        self.mode = LexMode::Start;
        self.state = EState::TopLevel;
        self.entry_opener = 0;
        self.metatype = MetaType::Unknown;
        self.junk_count = 0;
    }

    fn name_action(&mut self) {
        if self.state == EState::AfterAt {
            let etype = String::from_utf8_lossy(&self.text).to_ascii_lowercase();
            self.state = EState::AfterType;
            if etype == "comment" {
                self.metatype = MetaType::Comment;
                self.state = EState::InComment;
            } else if etype == "preamble" {
                self.metatype = MetaType::Preamble;
            } else if etype == "string" {
                self.metatype = MetaType::MacroDef;
            } else {
                self.metatype = MetaType::Regular;
            }
        }
    }

    fn check_runaway_string(&mut self, chunk: &[u8]) {
        const ALPHA: &[u8] = b"abcdefghijklmnopqrstuvwxyz";
        const NAMEC: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789:+/'.-";
        #[derive(PartialEq)]
        enum G {
            None,
            Entry,
            Field,
            Giveup,
        }
        if self.apparent_runaway {
            return;
        }
        let inset = |set: &[u8], c: u8| c != 0 && set.contains(&c.to_ascii_lowercase());
        let len = chunk.len();
        let mut guess = G::None;
        let mut i = 1;
        while i < len && chunk[i] == b' ' {
            i += 1;
        }
        if i < len && chunk[i] == b'@' {
            i += 1;
            while i < len && chunk[i] == b' ' {
                i += 1;
            }
            guess = G::Entry;
        }
        if i < len && inset(ALPHA, chunk[i]) {
            while i < len && inset(NAMEC, chunk[i]) {
                i += 1;
            }
            while i < len && chunk[i] == b' ' {
                i += 1;
            }
            if i == len {
                guess = G::Giveup;
            } else if guess == G::Entry {
                if chunk[i] != b'{' && chunk[i] != b'(' {
                    guess = G::Giveup;
                }
            } else {
                guess = if chunk[i] == b'=' { G::Field } else { G::Giveup };
            }
        } else {
            guess = G::Giveup;
        }
        if guess != G::Giveup {
            let msg = format!("possible runaway string started at line {}", self.string_start);
            self.lex_report(ErrClass::LexWarn, msg);
            self.apparent_runaway = true;
        }
    }

    fn end_string(&mut self) {
        if self.brace_depth > 0 {
            self.lexical_error("unbalanced braces: too many {'s");
            self.brace_depth = 0;
        }
        self.string_opener = 0;
        self.string_start = -1;
        self.tok = Tok::String;
        if self.state == EState::InComment {
            if self.text.first() == Some(&b'(') {
                self.text[0] = b'{';
                let n = self.text.len();
                self.text[n - 1] = b'}';
            }
            self.state = EState::TopLevel;
            self.mode = LexMode::Start;
        } else {
            self.mode = LexMode::Entry;
        }
    }

    fn lex_string(&mut self) -> bool {
        loop {
            let c = self.cur();
            match c {
                -1 => return false,
                0x0A => {
                    let chunk = self.text.len();
                    self.pos += 1;
                    self.line += 1;
                    self.text.push(b' ');
                    loop {
                        let c = self.cur();
                        if c < 0 || isin(b"\n{}()\"\\", c) {
                            break;
                        }
                        if (9..=13).contains(&c) {
                            self.text.push(b' ');
                            self.pos += 1;
                        } else {
                            self.take_char(true);
                        }
                    }
                    let ch = self.text[chunk..].to_vec();
                    self.check_runaway_string(&ch);
                }
                0x7B => {
                    self.brace_depth += 1;
                    self.text.push(b'{');
                    self.pos += 1;
                }
                0x7D => {
                    self.brace_depth -= 1;
                    self.text.push(b'}');
                    self.pos += 1;
                    if self.string_opener == b'{' && self.brace_depth == 0 {
                        self.end_string();
                        return true;
                    }
                    if self.brace_depth < 0 {
                        self.lexical_error("unbalanced braces: too many }'s");
                        self.brace_depth = 0;
                    }
                }
                0x28 => {
                    self.paren_depth += 1;
                    self.text.push(b'(');
                    self.pos += 1;
                }
                0x29 => {
                    self.paren_depth -= 1;
                    self.text.push(b')');
                    self.pos += 1;
                    if self.string_opener == b'(' && self.paren_depth == 0 {
                        self.end_string();
                        return true;
                    }
                }
                0x22 => {
                    self.text.push(b'"');
                    self.pos += 1;
                    if self.string_opener == b'"' && self.brace_depth == 0 {
                        self.end_string();
                        return true;
                    }
                }
                _ => {
                    if c == b'\r' as i32 || c == b'\t' as i32 {
                        let next = self.peek(1);
                        if next < 0 || isin(b"\n{}()\"", next) {
                            self.text.push(b' ');
                            self.pos += 1;
                            continue;
                        }
                    }
                    loop {
                        let c = self.cur();
                        if c < 0 || isin(b"\n{}()\"", c) {
                            break;
                        }
                        self.take_char(true);
                    }
                }
            }
        }
    }

    fn start_string(&mut self, opener: u8) -> Tok {
        self.string_opener = opener;
        self.brace_depth = (opener == b'{') as i32;
        self.paren_depth = (opener == b'(') as i32;
        self.string_start = self.line;
        self.apparent_runaway = false;
        self.text.push(opener);
        self.pos += 1;
        if opener == b'"' && self.state == EState::InComment {
            self.lexical_error("comment entries must be delimited by either braces or parentheses");
            self.state = EState::TopLevel;
            self.mode = LexMode::Start;
            return Tok::Quote;
        }
        if self.state != EState::InEntry && self.state != EState::InComment {
            self.lexical_warning("start of string seen at weird place");
        }
        self.mode = LexMode::String;
        if !self.lex_string() {
            self.text.clear();
            return Tok::Eof;
        }
        Tok::String
    }

    fn skip_comment(&mut self) -> bool {
        let mut k = 1;
        let mut c;
        loop {
            c = self.peek(k);
            if c < 0 || c == b'\n' as i32 {
                break;
            }
            k += 1;
        }
        if c < 0 {
            return false;
        }
        self.pos += k + 1;
        self.line += 1;
        true
    }

    fn lex_start(&mut self) -> Tok {
        if self.pos == 0 && self.cur() == 0xEF && self.peek(1) == 0xBB && self.peek(2) == 0xBF {
            self.pos += 3;
        }
        loop {
            self.tok_pos = self.pos;
            let c = self.cur();
            match c {
                -1 => return Tok::Eof,
                0x40 => {
                    self.pos += 1;
                    self.text.push(b'@');
                    if self.state == EState::TopLevel {
                        self.state = EState::AfterAt;
                        self.mode = LexMode::Entry;
                        if self.junk_count > 0 {
                            let msg = format!("{} characters of junk seen at toplevel", self.junk_count);
                            self.lex_report(ErrClass::LexWarn, msg);
                            self.junk_count = 0;
                        }
                    } else {
                        self.lexical_warning("\"@\" in strange place -- should get syntax error");
                    }
                    return Tok::At;
                }
                0x0A => {
                    self.pos += 1;
                    self.line += 1;
                }
                0x20 | 0x0D | 0x09 => self.pos += 1,
                _ => {
                    if c == b'%' as i32 && self.skip_comment() {
                        continue;
                    }
                    let start = self.pos;
                    let mut chars = 0;
                    loop {
                        let c = self.cur();
                        if c < 0 || isin(b"@\n \r\t", c) {
                            break;
                        }
                        self.take_char(false);
                        chars += 1;
                    }
                    // Text::BibTeX 0.x counts bytes of its copy.
                    self.junk_count += match self.copy {
                        None => chars,
                        Some(TmpCopy::Nfd) => (self.pos - start) as i64,
                        Some(TmpCopy::Nfc) => crate::unicode::nfc(&String::from_utf8_lossy(&self.buf[start..self.pos])).len() as i64,
                    };
                }
            }
        }
    }

    fn lex_entry(&mut self) -> Tok {
        loop {
            self.tok_pos = self.pos;
            self.tok_start_line = self.line;
            let c = self.cur();
            if c == -1 {
                return Tok::Eof;
            }
            if c == b'\n' as i32 {
                self.pos += 1;
                self.line += 1;
                continue;
            }
            if c == b' ' as i32 || c == b'\r' as i32 || c == b'\t' as i32 {
                self.pos += 1;
                continue;
            }
            if c == b'%' as i32 {
                if !self.skip_comment() {
                    self.pos = self.buf.len();
                }
                continue;
            }
            if is_digit(c) || is_name_char(c) {
                let mut all_digits = true;
                loop {
                    let c = self.cur();
                    if !(c >= 0 && (is_digit(c) || is_name_char(c))) {
                        break;
                    }
                    if !is_digit(c) {
                        all_digits = false;
                    }
                    self.take_char(true);
                }
                if all_digits {
                    return Tok::Number;
                }
                self.name_action();
                return Tok::Name;
            }
            match c as u8 {
                b'{' => {
                    if self.state == EState::InEntry || self.state == EState::InComment {
                        return self.start_string(b'{');
                    }
                    self.pos += 1;
                    self.text.push(b'{');
                    if self.state == EState::AfterType {
                        self.state = EState::InEntry;
                        self.entry_opener = b'{';
                        return Tok::EntryOpen;
                    }
                    self.lexical_warning("\"{\" in strange place -- should get a syntax error");
                    return Tok::LBrace;
                }
                b'}' => {
                    self.pos += 1;
                    self.text.push(b'}');
                    if self.state == EState::InEntry {
                        if self.entry_opener == b'(' {
                            self.lexical_warning("entry started with \"(\", but ends with \"}\"");
                        }
                        self.initialize_lexer_state();
                        return Tok::EntryClose;
                    }
                    self.lexical_warning("\"}\" in strange place -- should get a syntax error");
                    return Tok::RBrace;
                }
                b'(' => {
                    if self.state == EState::InComment {
                        return self.start_string(b'(');
                    }
                    self.pos += 1;
                    self.text.push(b'(');
                    if self.state == EState::AfterType {
                        self.state = EState::InEntry;
                        self.entry_opener = b'(';
                    } else {
                        self.lexical_warning("\"(\" in strange place -- should get a syntax error");
                    }
                    return Tok::EntryOpen;
                }
                b')' => {
                    self.pos += 1;
                    self.text.push(b')');
                    if self.state == EState::InEntry {
                        if self.entry_opener == b'{' {
                            self.lexical_warning("entry started with \"{\", but ends with \")\"");
                        }
                        self.initialize_lexer_state();
                    } else {
                        self.lexical_warning("\")\" in strange place -- should get a syntax error");
                    }
                    return Tok::EntryClose;
                }
                b'=' => {
                    self.pos += 1;
                    self.text.push(b'=');
                    return Tok::Equals;
                }
                b'#' => {
                    self.pos += 1;
                    self.text.push(b'#');
                    return Tok::Hash;
                }
                b',' => {
                    self.pos += 1;
                    self.text.push(b',');
                    return Tok::Comma;
                }
                b'"' => return self.start_string(b'"'),
                _ => {}
            }
            if is_invalid_entry_char(c) {
                if c < 32 || c == 127 {
                    let msg = format!("invalid token (character \\x{:02X})", c);
                    self.lex_report(ErrClass::LexWarn, msg);
                } else {
                    let msg = format!("invalid token (text was '{}')", c as u8 as char);
                    self.lex_report(ErrClass::LexWarn, msg);
                }
            }
            self.pos += 1;
        }
    }

    fn lex(&mut self) {
        self.text.clear();
        self.tok_start_line = self.line;
        self.tok = if self.mode == LexMode::Start { self.lex_start() } else { self.lex_entry() };
        self.tok_line = self.line;
        self.have_tok = true;
    }

    fn text_str(&self) -> String {
        String::from_utf8_lossy(&self.text).into_owned()
    }

    fn syntax_error(&mut self, msg: String) {
        self.lex_report(ErrClass::Syntax, msg);
    }

    fn expected(&mut self, expect: &[Tok], suffix: Option<&str>) {
        let mut msg = String::new();
        if self.tok == Tok::Eof {
            msg.push_str("at end of input");
        } else {
            let mut n = self.text.len();
            msg.push_str("found \"");
            if n > MAX_BAD_TEXT {
                n = MAX_BAD_TEXT;
                while n > 0 && (self.text[n] & 0xC0) == 0x80 {
                    n -= 1;
                }
                msg.push_str(&String::from_utf8_lossy(&self.text[..n]));
                msg.push_str("...");
            } else {
                msg.push_str(&String::from_utf8_lossy(&self.text[..n]));
            }
            msg.push('"');
        }
        msg.push_str(if expect.len() > 1 { ", expected one of: " } else { ", expected " });
        let ne = expect.len();
        for (i, t) in expect.iter().enumerate() {
            msg.push_str(token_name(*t));
            if ne >= 2 && i < ne - 2 {
                msg.push_str(", ");
            } else if ne >= 2 && i == ne - 2 {
                msg.push_str(" or ");
            }
        }
        if let Some(s) = suffix {
            msg.push_str(s);
        }
        self.syntax_error(msg);
    }

    fn at_name(&self) -> bool {
        self.tok == Tok::Name && self.text.first() == Some(&b'@')
    }

    fn restart_at(&mut self) {
        self.pos = self.tok_pos;
        self.line = self.tok_start_line;
        self.initialize_lexer_state();
        self.lex();
        self.bail = true;
    }

    fn check_at(&mut self) -> bool {
        if !self.at_name() {
            return false;
        }
        self.expected(&[Tok::EntryClose], Some(SKIPPING));
        self.restart_at();
        true
    }

    fn resync(&mut self, set: u32) {
        loop {
            if self.at_name() {
                self.restart_at();
                return;
            }
            if (set & tokset(self.tok)) != 0 || self.tok == Tok::Eof {
                return;
            }
            self.lex();
        }
    }

    fn token_text(&self, string: bool) -> String {
        let t = &self.text[..];
        if string && t.len() >= 2 {
            String::from_utf8_lossy(&t[1..t.len() - 1]).into_owned()
        } else {
            String::from_utf8_lossy(t).into_owned()
        }
    }

    fn simple_value(&mut self, out: &mut Vec<SimpleValue>) {
        match self.tok {
            Tok::String => {
                out.push(SimpleValue { nodetype: NodeType::String, text: Some(self.token_text(true)), line: self.tok_line });
                self.lex();
            }
            Tok::Number => {
                out.push(SimpleValue { nodetype: NodeType::Number, text: Some(self.token_text(false)), line: self.tok_line });
                self.lex();
            }
            Tok::Name => {
                out.push(SimpleValue { nodetype: NodeType::Macro, text: Some(self.token_text(false)), line: self.tok_line });
                self.lex();
            }
            _ => {
                self.expected(&[Tok::Number, Tok::Name, Tok::String], None);
                self.resync(tokset(Tok::EntryClose) | tokset(Tok::Hash) | tokset(Tok::Comma));
            }
        }
    }

    fn value(&mut self, out: &mut Vec<SimpleValue>) {
        self.simple_value(out);
        while !self.bail && self.tok == Tok::Hash {
            self.lex();
            self.simple_value(out);
        }
    }

    fn field(&mut self, entry: &mut EntryAst) {
        let name = self.token_text(false);
        let line = self.tok_line;
        if name.as_bytes().first().is_some_and(|c| c.is_ascii_digit()) {
            self.syntax_error(format!("invalid field name \"{}\": cannot start with digit", name));
        }
        entry.fields.push(FieldNode { name, line, values: Vec::new() });
        self.lex();
        if self.tok != Tok::Equals {
            self.expected(&[Tok::Equals], None);
            self.resync(tokset(Tok::EntryClose) | tokset(Tok::Comma));
            return;
        }
        self.lex();
        let mut vals = Vec::new();
        self.value(&mut vals);
        if let Some(f) = entry.fields.last_mut() {
            f.values = vals;
        }
    }

    fn fields(&mut self, entry: &mut EntryAst) {
        loop {
            if self.tok == Tok::Name {
                if self.check_at() {
                    return;
                }
                self.field(entry);
                if self.bail || self.tok != Tok::Comma {
                    return;
                }
                self.lex();
                continue;
            }
            if self.tok == Tok::EntryClose {
                return;
            }
            self.expected(&[Tok::Name, Tok::EntryClose], None);
            self.resync(tokset(Tok::EntryClose));
            return;
        }
    }

    fn contents(&mut self, entry: &mut EntryAst) {
        match entry.metatype {
            MetaType::Regular => {
                if self.tok == Tok::Name || self.tok == Tok::Number {
                    entry.key = Some(self.token_text(false));
                    self.lex();
                    // an entry with a key but no fields (@misc{key}) is a
                    // syntax error in biber 2.24's btparse
                    if self.tok != Tok::Comma {
                        self.expected(&[Tok::Comma], None);
                        self.resync(tokset(Tok::EntryClose));
                        return;
                    }
                    self.lex();
                    self.fields(entry);
                    return;
                }
            }
            MetaType::MacroDef => {
                if self.tok == Tok::Name || self.tok == Tok::EntryClose {
                    self.fields(entry);
                    return;
                }
            }
            MetaType::Preamble => {
                if matches!(self.tok, Tok::Number | Tok::Name | Tok::String) {
                    let mut v = Vec::new();
                    self.value(&mut v);
                    entry.value = v;
                    return;
                }
            }
            _ => {}
        }
        self.expected(&[Tok::Number, Tok::Name, Tok::EntryClose, Tok::String], None);
        self.resync(tokset(Tok::EntryClose));
    }

    fn body(&mut self, entry: &mut EntryAst) {
        if self.tok == Tok::String && entry.metatype == MetaType::Comment {
            entry.value = vec![SimpleValue { nodetype: NodeType::String, text: Some(self.token_text(true)), line: self.tok_line }];
            self.have_tok = false;
            return;
        }
        if self.tok == Tok::EntryOpen && entry.metatype != MetaType::Comment {
            self.lex();
            self.contents(entry);
            if self.bail {
                return;
            }
            if self.tok == Tok::EntryClose {
                self.have_tok = false;
                return;
            }
            if self.check_at() {
                return;
            }
            self.expected(&[Tok::EntryClose], Some(SKIPPING));
            self.initialize_lexer_state();
            self.resync(tokset(Tok::At));
            return;
        }
        if self.tok == Tok::String {
            self.expected(&[Tok::EntryOpen], None);
        } else if !self.check_at() {
            self.expected(&[Tok::EntryOpen, Tok::String], None);
        }
        if !self.bail {
            self.resync(tokset(Tok::At));
        }
    }

    /// parse_one: Ok(Some) entry, Ok(None) EOF, Err(true) failed, Err(false) skipped
    fn parse_one(&mut self) -> Result<Option<EntryAst>, bool> {
        self.bail = false;
        if !self.have_tok {
            self.lex();
        }
        if self.tok == Tok::Eof {
            return Ok(None);
        }
        if self.tok != Tok::At {
            self.expected(&[Tok::At], None);
            self.initialize_lexer_state();
            self.resync(tokset(Tok::At));
            return Err(true);
        }
        self.attempts += 1;
        self.lex();
        if self.tok != Tok::Name {
            self.expected(&[Tok::Name], None);
            self.resync(tokset(Tok::At));
            return Err(true);
        }
        let mut entry = EntryAst { metatype: self.metatype, etype: self.token_text(false), line: self.tok_line, key: None, fields: Vec::new(), value: Vec::new() };
        self.lex();
        // biber 2.24's btparse has no bare @comment (text after "@comment"
        // that is not delimited is a syntax error, unlike in BibTeX)
        self.body(&mut entry);
        Ok(Some(entry))
    }

    /// bt_parse_entry: the next entry and its status, or None at EOF.
    fn parse_entry(&mut self) -> Option<(EntryAst, bool)> {
        loop {
            let before = self.errs.serious_count();
            match self.parse_one() {
                Ok(Some(e)) => {
                    let status = self.errs.serious_count() == before;
                    self.entries += 1;
                    return Some((e, status));
                }
                Ok(None) => {
                    if self.entries == 0 && self.attempts == 0 {
                        self.expected(&[Tok::At], None);
                        self.attempts += 1;
                    }
                    return None;
                }
                Err(false) => continue,
                Err(true) => {}
            }
        }
    }
}

const SKIPPING: &str = " (skipping to next \"@\")";

/// `bt_postprocess_string`: drop CRs, and with `collapse` collapse spaces.
fn postprocess_string(s: Option<&str>, collapse: bool) -> Option<String> {
    let s = s?;
    let mut out = String::with_capacity(s.len());
    let mut prev_space = collapse;
    for ch in s.chars() {
        if ch == '\r' {
            continue;
        }
        if collapse && ch == ' ' {
            if prev_space {
                continue;
            }
            prev_space = true;
        } else {
            prev_space = false;
        }
        out.push(ch);
    }
    if collapse && out.ends_with(' ') {
        out.pop();
    }
    Some(out)
}

/// `bt_postprocess_value` with replace: the single resulting string.
fn postprocess_value(macros: &Macros, errs: &mut Errors, filename: &str, values: &[SimpleValue], collapse: bool) -> Option<String> {
    let pasting = values.len() > 1;
    let string_collapse = if pasting { false } else { collapse };
    let mut paste = String::new();
    let mut last: Option<String> = None;
    for sv in values {
        let tmp: Option<String> = match sv.nodetype {
            NodeType::Macro => {
                let t = macros.text(errs, sv.text.as_deref().unwrap_or(""), Some(filename), sv.line);
                postprocess_string(t.as_deref(), string_collapse)
            }
            NodeType::String => postprocess_string(sv.text.as_deref(), string_collapse),
            NodeType::Number => sv.text.clone(),
        };
        if pasting {
            if let Some(t) = &tmp {
                paste.push_str(t);
            }
        } else {
            last = tmp;
        }
    }
    if pasting {
        return postprocess_string(Some(&paste), collapse);
    }
    last
}

/// Parse a whole buffer as Text::BibTeX::File would, post-processing each
/// entry (BTO_FULL, or BTO_MACRO for @string) and storing @string macros
/// in `macros`. Returns the entries and all errors in report order.
///
/// `filename` is used in messages. The buffer must be valid UTF-8.
pub fn parse_file(input: &str, filename: &str, macros: &mut Macros) -> (Vec<BtEntry>, Errors) {
    parse_file_as(input, filename, macros, None)
}

/// [`parse_file`], as the Text::BibTeX 0.x of biber before 2.24 when
/// `legacy` names the form of its temporary copy: it reports each undefined
/// macro in an `@string` value twice, counts junk in bytes of the copy, and
/// its messages show the copy's UTF-8 bytes read as Latin-1 (biber decodes
/// them once more), e.g. `undefined macro "Ã¼nd"` for `ünd` in NFC.
pub fn parse_file_as(input: &str, filename: &str, macros: &mut Macros, legacy: Option<TmpCopy>) -> (Vec<BtEntry>, Errors) {
    let (out, mut errs) = parse_file_inner(input, filename, macros, legacy);
    if let Some(form) = legacy {
        for e in &mut errs.list {
            if !e.message.is_ascii() {
                let bytes = if form == TmpCopy::Nfc { crate::unicode::nfc(&e.message) } else { crate::unicode::nfd(&e.message) };
                e.message = bytes.bytes().map(char::from).collect();
            }
        }
    }
    (out, errs)
}

fn parse_file_inner(input: &str, filename: &str, macros: &mut Macros, legacy: Option<TmpCopy>) -> (Vec<BtEntry>, Errors) {
    let legacy_copy = legacy;
    let legacy = legacy.is_some();
    let mut p = Parser::new(input.as_bytes(), filename, legacy_copy);
    let mut out = Vec::new();
    while let Some((ast, status)) = p.parse_entry() {
        let mut errs = std::mem::take(&mut p.errs);
        let before = errs.list.len();
        let macrodef = ast.metatype == MetaType::MacroDef;
        let e = postprocess_entry(macros, &mut errs, filename, ast, status);
        if legacy && macrodef {
            let again: Vec<BtError> = errs.list[before..].iter().filter(|x| x.message.starts_with("undefined macro")).cloned().collect();
            errs.list.extend(again);
        }
        p.errs = errs;
        out.push(e);
    }
    (out, p.errs)
}

fn postprocess_entry(macros: &mut Macros, errs: &mut Errors, filename: &str, ast: EntryAst, status: bool) -> BtEntry {
    let etype = bt_lowercase(&ast.etype);
    let mut e = BtEntry {
        metatype: ast.metatype,
        etype,
        key: ast.key,
        fields: Vec::new(),
        values: HashMap::default(),
        lines: HashMap::default(),
        line: ast.line,
        value: None,
        status,
    };
    match ast.metatype {
        MetaType::Regular | MetaType::MacroDef => {
            let collapse = ast.metatype == MetaType::Regular;
            for f in ast.fields {
                let name = bt_lowercase(&f.name);
                let v = if f.values.is_empty() { None } else { postprocess_value(macros, errs, filename, &f.values, collapse) };
                if ast.metatype == MetaType::MacroDef && !f.values.is_empty() {
                    macros.add(Some(errs), &name, v.clone(), Some(filename), f.line);
                }
                e.fields.push(name.clone());
                e.values.insert(name.clone(), v);
                e.lines.insert(name, f.line);
            }
        }
        MetaType::Comment | MetaType::Preamble => {
            if !ast.value.is_empty() {
                e.value = postprocess_value(macros, errs, filename, &ast.value, true);
            }
        }
        MetaType::Unknown => {}
    }
    e
}
