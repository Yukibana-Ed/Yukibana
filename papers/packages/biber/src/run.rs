//! One biber run, from .bcf bytes and options to .bbl/.blg bytes and an
//! exit status, without touching the file system itself.

use crate::biber::{Biber, FileSource, OutputFile, ParseStore, RunOutput};

/// The input of a run.
pub struct RunInput<'a> {
    /// The control file's name as given on the command line (`main.bcf`).
    /// In tool mode (option `tool`), the data source's name instead.
    pub bcf_name: &'a str,
    /// The control file's bytes (unused in tool mode).
    pub bcf: &'a [u8],
    /// Biber options as (name, value), names with `_` (`sortlocale`,
    /// `output_encoding`), as from the command line. Flags have value "1".
    /// `collate_options` may repeat, each value `key=value`; `dot_include`
    /// is a comma-separated list.
    pub options: &'a [(String, String)],
}

/// Run biber.
///
/// Returns the main output's bytes in `bbl` (the .bbl, or the .bib, .dot or
/// .bltxml of `output_format`; empty after a fatal error, like biber; not
/// written at all when `output` is `Kept`, and the file deleted when it is
/// `Deleted`), the .blg text and the exit
/// status (0, or 2 after an error). `store` caches
/// .bib parses between runs; a cached result is identical to a cold one.
///
/// Config files: `configfile` is read through `files` unless `noconf` is
/// given; without it, `biber.conf` or `.biber.conf` is used when `files`
/// has one. Tool mode also reads biber's own `biber-tool.conf` first.
pub fn run(input: &RunInput, files: &dyn FileSource, store: Option<&mut ParseStore>) -> RunOutput {
    let mut b = Biber::new(files);
    b.parse_store = store;
    b.ctrl_file = input.bcf_name.to_string();
    b.output_target = output_target(input.bcf_name, input.options);
    b.ctrl_dir = match input.bcf_name.rfind('/') {
        Some(p) => input.bcf_name[..p].to_string(),
        None => String::new(),
    };
    let has = |k: &str| input.options.iter().any(|(o, _)| o == k);
    let opt = |k: &str| input.options.iter().rev().find(|(o, _)| o == k).map(|(_, v)| v.as_str());
    let tool = opt("tool").is_some_and(|v| v != "0" && !v.is_empty());
    if tool {
        #[cfg(any(feature = "tool", not(target_arch = "wasm32")))]
        if let Err(e) = b.cfg.apply_configfile(crate::conffile::BIBER_TOOL_CONF) {
            b.error_nodie(&format!("Failed to read biber config file 'biber-tool.conf'\n {}", e));
        }
        #[cfg(not(any(feature = "tool", not(target_arch = "wasm32"))))]
        {
            b.error_nodie("Tool mode is not built into this biber (feature 'tool')");
            return RunOutput { bbl: Vec::new(), blg: b.blg, exit: 2, output: OutputFile::Kept };
        }
    }
    if !has("noconf") {
        let conf = match opt("configfile") {
            Some(c) => match files.read(c) {
                Some(bytes) => Some((c.to_string(), bytes)),
                None => {
                    let msg = format!("ERROR - Cannot find config file '{}'\n", c);
                    return RunOutput { bbl: Vec::new(), blg: msg, exit: 2, output: OutputFile::Kept };
                }
            },
            None => ["biber.conf", ".biber.conf"].iter().find_map(|n| files.read(n).map(|b| (n.to_string(), b))),
        };
        if let Some((name, bytes)) = conf {
            let text = String::from_utf8_lossy(&bytes).into_owned();
            if let Err(e) = b.cfg.apply_configfile(&text) {
                b.error_nodie(&format!("Failed to read biber config file '{}'\n {}", name, e));
                return RunOutput { bbl: Vec::new(), blg: b.blg, exit: 2, output: OutputFile::Kept };
            }
        }
    }
    b.cfg.apply_blx_defaults();
    let mut dot_include: Option<Vec<String>> = None;
    for (k, v) in input.options {
        match k.as_str() {
            "collate_options" => {
                if let Some((ck, cv)) = v.split_once('=') {
                    b.cfg.collate_options.insert(ck.to_string(), cv.to_string());
                }
                b.cfg.mark_configfile("collate_options");
            }
            "dot_include" => dot_include.get_or_insert_with(Vec::new).extend(v.split(',').filter(|s| !s.is_empty()).map(|s| s.to_lowercase())),
            _ => b.cfg.set_cmdline(k, v.clone()),
        }
    }
    if let Some(d) = dot_include {
        b.cfg.dot_include = d;
    }
    if !b.cfg.is_explicit("output_format") {
        b.cfg.set("output_format", if tool { "bibtex" } else { "bbl" });
    }
    let fieldcase = b.cfg.gets("output_fieldcase").to_lowercase();
    b.cfg.set("output_fieldcase", fieldcase);
    b.pinned = pinned_version(input.options);
    if let Some(v) = b.pinned {
        b.version = v;
    }
    b.info(&format!("This is Biber {} (biber-rs)", b.version.as_str()));
    // bin/biber checks the encodings before it opens the output file
    if b.normalise_utf8().is_err() {
        b.display_end();
        return RunOutput { bbl: Vec::new(), blg: b.blg, exit: 2, output: OutputFile::Kept };
    }
    let r = if tool {
        b.tool_mode_setup(input.bcf_name);
        b.prepare_tool()
    } else {
        b.parse_ctrlfile(input.bcf).and_then(|_| b.prepare())
    };
    match r {
        Ok(()) => {
            let format = b.cfg.gets("output_format").to_string();
            let bytes = match format.as_str() {
                "bibtex" => {
                    let text = b.bibtex_text();
                    encode_output(&b, &text)
                }
                #[cfg(any(feature = "dot", not(target_arch = "wasm32")))]
                "dot" => {
                    let text = b.dot_text();
                    encode_output(&b, &text)
                }
                "biblatexml" => {
                    let text = b.biblatexml_text();
                    encode_output(&b, &text)
                }
                _ => {
                    let text = b.bbl_text();
                    encode_output(&b, &text)
                }
            };
            b.display_end();
            let exit = if b.errors > 0 { 2 } else { 0 };
            RunOutput { bbl: bytes, blg: b.blg, exit, output: OutputFile::Written }
        }
        Err(_) => {
            // "No data sources defined!" exits 0 without output
            let no_ds = b.errors == 0;
            b.display_end();
            RunOutput { bbl: Vec::new(), blg: b.blg, exit: if no_ds { 0 } else { 2 }, output: if b.output_deleted { OutputFile::Deleted } else { OutputFile::Written } }
        }
    }
}

/// The file biber writes its main output to (`get_output_target_file`),
/// as bin/biber names it: `output_file`, else from `name` (the control
/// file's name with `.bcf`, or in tool mode the data source's) and the
/// output format: `main.bbl`, `main.dot`, `main_biber.bib`, or in tool mode
/// `refs_bibertool.bib`/`.bltxml`; then under `output_directory` when that
/// is given (but never for `-`, standard output).
pub fn output_target(name: &str, options: &[(String, String)]) -> String {
    let opt = |k: &str| options.iter().rev().find(|(o, _)| o == k).map(|(_, v)| v.as_str());
    let tool = opt("tool").is_some_and(|v| v != "0" && !v.is_empty());
    let format = opt("output_format").unwrap_or(if tool { "bibtex" } else { "bbl" });
    let swap_ext = |s: &str, new: &str| -> String {
        let cut = match s.rfind(['.', '/', '\\']) {
            Some(p) if s[p..].starts_with('.') => p,
            _ => s.len(),
        };
        format!("{}{}", &s[..cut], new)
    };
    let file = match opt("output_file") {
        Some(f) => f.to_string(),
        None if tool => swap_ext(name, if format == "biblatexml" { "_bibertool.bltxml" } else { "_bibertool.bib" }),
        None => match format {
            "dot" => format!("{}dot", name.strip_suffix("bcf").unwrap_or(name)),
            "bibtex" => swap_ext(name, "_biber.bib"),
            _ => format!("{}bbl", name.strip_suffix("bcf").unwrap_or(name)),
        },
    };
    match opt("output_directory") {
        Some(d) if file != "-" => format!("{}/{}", d.trim_end_matches('/'), file.rsplit('/').next().unwrap_or(&file)),
        _ => file,
    }
}

/// The release the options pin: `texlive_year` (2020 to 2026) before
/// `biber_version` ("2.19"). Unknown values pin nothing.
fn pinned_version(options: &[(String, String)]) -> Option<crate::version::BiberVersion> {
    use crate::version::BiberVersion;
    let opt = |name: &str| options.iter().rev().find(|(k, _)| k == name).map(|(_, v)| v.as_str());
    opt("texlive_year").and_then(|y| y.parse().ok()).and_then(BiberVersion::for_texlive_year).or_else(|| opt("biber_version").and_then(BiberVersion::parse))
}

/// The output text, NFC and in the output encoding (unencodable
/// characters as `\x{…}`, as Encode's FB_PERLQQ writes them).
pub fn encode_output(b: &Biber, text: &str) -> Vec<u8> {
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
