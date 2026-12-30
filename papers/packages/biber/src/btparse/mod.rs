//! A port of btparse, the C BibTeX parser inside Text::BibTeX 1.00 (the
//! version bundled with biber 2.24): lexer, recursive-descent parser,
//! post-processing (macro expansion, pasting, whitespace collapsing), the
//! macro table, and the name/list splitting and formatting functions.
//!
//! Errors are collected, never printed, with the same classes and messages as
//! the C library, so that `BtError::as_string` gives the exact text biber logs.

mod names;
mod parser;

pub use names::{format_name_part, split_list, split_name, NamePart, SplitName};
pub use parser::{parse_file, parse_file_as, Macros};

/// The normalisation form of the temporary UTF-8 copy that Text::BibTeX 0.x
/// (biber before 2.24) parses: it decides how junk is counted and how text
/// quoted in a message reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TmpCopy {
    /// Written in NFC (2.16 to 2.20).
    Nfc,
    /// Written as given, that is NFD (2.21).
    Nfd,
}

/// The error classes of btparse (`bt_errclass`), in the same order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum ErrClass {
    Notify,
    Content,
    LexWarn,
    UsageWarn,
    LexErr,
    Syntax,
    UsageErr,
    Internal,
}

impl ErrClass {
    /// The class name used in messages (`bt_errclass_name`).
    pub fn name(self) -> Option<&'static str> {
        match self {
            ErrClass::Notify => None,
            ErrClass::Content | ErrClass::LexWarn | ErrClass::UsageWarn => Some("warning"),
            ErrClass::LexErr => Some("error"),
            ErrClass::Syntax => Some("syntax error"),
            ErrClass::UsageErr => Some("fatal error"),
            ErrClass::Internal => Some("internal error"),
        }
    }

    /// Text::BibTeX::Error::severity.
    pub fn severity(self) -> &'static str {
        match self {
            ErrClass::Notify => "notify",
            ErrClass::Content | ErrClass::LexWarn | ErrClass::UsageWarn => "warning",
            ErrClass::LexErr | ErrClass::Syntax => "error",
            ErrClass::UsageErr | ErrClass::Internal => "fatal",
        }
    }

    /// Whether this class makes an entry's parse "not ok".
    pub fn is_serious(self) -> bool {
        !matches!(self, ErrClass::Notify | ErrClass::Content | ErrClass::LexWarn)
    }
}

/// One error or warning, as Text::BibTeX::Error holds it.
#[derive(Debug, Clone)]
pub struct BtError {
    pub class: ErrClass,
    pub message: String,
    pub filename: Option<String>,
    /// Line number, or 0/negative when there is none.
    pub line: i64,
    pub item_desc: Option<String>,
    pub item: i64,
}

impl BtError {
    /// The string form `file, line N, item_desc M, class: message`
    /// (Text::BibTeX::Error::as_string, without the fatal "at ..." suffix).
    pub fn as_string(&self) -> String {
        let mut wh: Vec<String> = Vec::new();
        if let Some(f) = &self.filename {
            wh.push(f.clone());
        }
        if self.line > 0 {
            wh.push(format!("line {}", self.line));
        }
        if let Some(d) = &self.item_desc {
            if self.item > 0 {
                wh.push(format!("{} {}", d, self.item));
            }
        }
        if let Some(c) = self.class.name() {
            wh.push(c.to_string());
        }
        if wh.is_empty() {
            self.message.clone()
        } else {
            format!("{}: {}", wh.join(", "), self.message)
        }
    }

    pub fn is_fatal(&self) -> bool {
        self.class >= ErrClass::UsageErr
    }
}

/// Collected errors, in report order.
#[derive(Debug, Default, Clone)]
pub struct Errors {
    pub list: Vec<BtError>,
}

impl Errors {
    pub fn report(&mut self, class: ErrClass, filename: Option<&str>, line: i64, item_desc: Option<&str>, item: i64, message: String) {
        // The XS layer keeps item_desc only when item > 0.
        let (item_desc, item) = match item_desc {
            Some(d) if item > 0 => (Some(d.to_string()), item),
            _ => (None, 0),
        };
        self.list.push(BtError { class, message, filename: filename.map(str::to_string), line, item_desc, item });
    }

    fn serious_count(&self) -> usize {
        self.list.iter().filter(|e| e.class.is_serious()).count()
    }
}

/// Entry metatypes (`bt_metatype`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MetaType {
    Unknown,
    Regular,
    Comment,
    Preamble,
    MacroDef,
}

/// A parsed and post-processed entry, as a Text::BibTeX::Entry holds it.
#[derive(Debug, Clone)]
pub struct BtEntry {
    pub metatype: MetaType,
    /// Entry type, lowercased.
    pub etype: String,
    pub key: Option<String>,
    /// Field names (lowercased) in file order; a repeated field appears twice.
    pub fields: Vec<String>,
    /// Field values; for a repeated field the last value. `None` is an
    /// undefined macro.
    pub values: crate::fxhash::HashMap<String, Option<String>>,
    /// Line of each field name.
    pub lines: crate::fxhash::HashMap<String, i64>,
    /// Line of the entry type.
    pub line: i64,
    /// Value of @preamble/@comment entries.
    pub value: Option<String>,
    /// `parse_ok`
    pub status: bool,
}

impl BtEntry {
    /// The value of a field, `None` if absent or an undefined macro.
    pub fn get(&self, f: &str) -> Option<&str> {
        self.values.get(f).and_then(|v| v.as_deref())
    }

    pub fn exists(&self, f: &str) -> bool {
        self.values.contains_key(f)
    }

    /// Set a field (Text::BibTeX::Entry::set): appends to the field list if
    /// new. The value should already be NFD, as Text::BibTeX normalises it.
    pub fn set(&mut self, f: &str, v: String) {
        if !self.values.contains_key(f) {
            self.fields.push(f.to_string());
        }
        self.values.insert(f.to_string(), Some(v));
    }

    /// Delete a field from the list and values.
    pub fn delete(&mut self, f: &str) {
        self.values.remove(f);
        self.fields.retain(|x| x != f);
    }

    pub fn field_line(&self, f: &str) -> i64 {
        self.lines.get(f).copied().unwrap_or(0)
    }
}
