//! One biber run, from .bcf bytes and options to .bbl/.blg bytes and an
//! exit status, without touching the file system itself.

use crate::biber::{Biber, FileSource, ParseStore, RunOutput};

/// The input of a run.
pub struct RunInput<'a> {
    /// The control file's name as given on the command line (`main.bcf`).
    pub bcf_name: &'a str,
    /// The control file's bytes.
    pub bcf: &'a [u8],
    /// Biber options as (name, value), names with `_` (`sortlocale`,
    /// `output_encoding`), as from the command line. Flags have value "1".
    pub options: &'a [(String, String)],
}

/// Run biber.
///
/// Returns the .bbl bytes (empty after a fatal error, like biber), the
/// .blg text and the exit status (0, or 2 after an error). `store` caches
/// .bib parses between runs; a cached result is identical to a cold one.
pub fn run(input: &RunInput, files: &dyn FileSource, store: Option<&mut ParseStore>) -> RunOutput {
    let mut b = Biber::new(files);
    b.parse_store = store;
    b.ctrl_file = input.bcf_name.to_string();
    b.ctrl_dir = match input.bcf_name.rfind('/') {
        Some(p) => input.bcf_name[..p].to_string(),
        None => String::new(),
    };
    for (k, v) in input.options {
        b.cfg.set_cmdline(k, v.clone());
    }
    b.pinned = pinned_version(input.options);
    if let Some(v) = b.pinned {
        b.version = v;
    }
    b.info(&format!("This is Biber {} (biber-rs)", b.version.as_str()));
    let r = b.parse_ctrlfile(input.bcf).and_then(|_| b.prepare());
    match r {
        Ok(()) => {
            let text = b.bbl_text();
            let bbl = encode_output(&b, &text);
            b.display_end();
            let exit = if b.errors > 0 { 2 } else { 0 };
            RunOutput { bbl, blg: b.blg, exit }
        }
        Err(_) => {
            // "No data sources defined!" exits 0 without output
            let no_ds = b.errors == 0;
            b.display_end();
            RunOutput { bbl: Vec::new(), blg: b.blg, exit: if no_ds { 0 } else { 2 } }
        }
    }
}

/// The release the options pin: `texlive_year` (2020 to 2026) before
/// `biber_version` ("2.19"). Unknown values pin nothing.
fn pinned_version(options: &[(String, String)]) -> Option<crate::version::BiberVersion> {
    use crate::version::BiberVersion;
    let opt = |name: &str| options.iter().rev().find(|(k, _)| k == name).map(|(_, v)| v.as_str());
    opt("texlive_year").and_then(|y| y.parse().ok()).and_then(BiberVersion::for_texlive_year).or_else(|| opt("biber_version").and_then(BiberVersion::parse))
}

fn encode_output(b: &Biber, text: &str) -> Vec<u8> {
    let oe = b.cfg.gets("output_encoding");
    let nfc = crate::unicode::nfc(text);
    if oe == "UTF-8" {
        return nfc.into_bytes();
    }
    match crate::encoding::find(oe) {
        Some(e) => crate::encoding::encode_perlqq(e, &nfc),
        None => nfc.into_bytes(),
    }
}
