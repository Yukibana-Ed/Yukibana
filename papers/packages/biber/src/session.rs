//! Incremental use: a `Session` keeps what does not change between runs
//! (today the parsed .bib files, keyed by content hash and the options the
//! parse depends on) so that editing a document re-runs biber cheaply. A
//! cached result is always byte-identical to a cold run.

use std::hash::{Hash, Hasher};

use crate::biber::{FileSource, ParseStore, RunOutput};
use crate::run::{RunInput, run};

/// The cache key of a .bib parse: the file's name and decoded text and the
/// options `parse_bib` reads. The macro table at the start of the parse is
/// checked separately (see `Biber::parse_cached`).
pub fn parse_key(filename: &str, text: &str, verbs: &[String], decodeset: &str, months: bool, version: crate::version::BiberVersion) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    filename.hash(&mut h);
    text.hash(&mut h);
    verbs.hash(&mut h);
    decodeset.hash(&mut h);
    months.hash(&mut h);
    version.hash(&mut h);
    h.finish()
}

/// State kept between runs of one document.
#[derive(Default)]
pub struct Session {
    store: ParseStore,
}

impl Session {
    pub fn new() -> Self {
        Session::default()
    }

    /// Run biber, reusing cached parses. Same contract as [`run`].
    pub fn run(&mut self, input: &RunInput, files: &dyn FileSource) -> RunOutput {
        run(input, files, Some(&mut self.store))
    }

    /// Drop every cached parse.
    pub fn clear(&mut self) {
        self.store.clear();
    }
}
