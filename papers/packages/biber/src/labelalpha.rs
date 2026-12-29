//! labelalpha generation (`_genlabel` and friends of Biber::Internals).
//! Owner area "labels": not ported yet, so alphabetic styles get no label.

use crate::biber::Biber;
use crate::section::DataList;

impl Biber<'_> {
    /// `_genlabel`: (label, sortlabel) for an entry, or None when not
    /// available (not yet ported).
    pub fn genlabel(&self, _key: &str, _dl: &DataList) -> Option<(String, String)> {
        None
    }
}
