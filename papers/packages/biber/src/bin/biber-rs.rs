//! `biber-rs`: biber's command line over the Rust port. Reads the .bcf and
//! data files from the file system and writes the .bbl and .blg next to the
//! control file, as biber does.

use std::collections::HashMap;
use std::process::ExitCode;

use biber::{FileSource, RunInput, run};

struct Fs;

impl FileSource for Fs {
    fn read(&self, name: &str) -> Option<Vec<u8>> {
        std::fs::read(name).ok()
    }
}

/// Options that take a value (`--opt value` or `--opt=value`).
const VALUED: &[&str] = &[
    "sortlocale", "output_file", "output_encoding", "input_encoding", "output_format", "configfile", "output_safecharsset", "namesep", "others_string", "xsvsep", "output_xdatasep",
    "output_xnamesep", "annotation_marker", "named_annotation_marker", "input_format", "dot_include", "listsep", "mincrossrefs", "minxrefs", "decodecharsset", "output_indent",
    "output_fieldcase", "output_field_order", "logfile", "outfile", "output_directory", "collate_options", "biber_version", "texlive_year", "sortcase", "sortupper", "xdatamarker", "xdatasep",
    "xnamesep", "output_listsep", "output_namesep", "output_annotation_marker", "output_named_annotation_marker", "output_xdatamarker", "isbn_normalise", "wraplines",
];

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut opts: Vec<(String, String)> = Vec::new();
    let mut files: Vec<String> = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if let Some(o) = a.strip_prefix("--").or_else(|| a.strip_prefix('-').filter(|s| s.len() > 1)) {
            let (name, val) = match o.split_once('=') {
                Some((n, v)) => (n.replace('-', "_"), Some(v.to_string())),
                None => (o.replace('-', "_"), None),
            };
            let name = match name.as_str() {
                "u" => "output_safechars".to_string(),
                "U" => "output_safecharsset".to_string(),
                "l" => "sortlocale".to_string(),
                "O" => "output_file".to_string(),
                "q" => "quiet".to_string(),
                "outfile" => "output_file".to_string(),
                "version" | "v" => {
                    println!("biber version: 2.24 (biber-rs)");
                    return ExitCode::SUCCESS;
                }
                n => n.to_string(),
            };
            let (name, val) = if let Some(n) = name.strip_prefix("no").filter(|n| !VALUED.contains(n) && ["conf"].contains(n) == false && false) { (n.to_string(), Some("0".to_string())) } else { (name, val) };
            if VALUED.contains(&name.as_str()) && val.is_none() {
                i += 1;
                opts.push((name, args.get(i).cloned().unwrap_or_default()));
            } else {
                opts.push((name, val.unwrap_or_else(|| "1".into())));
            }
        } else {
            files.push(a.clone());
        }
        i += 1;
    }
    let Some(mut bcf) = files.first().cloned() else {
        eprintln!("biber-rs: no control file given");
        return ExitCode::from(2);
    };
    if !bcf.ends_with(".bcf") && std::fs::metadata(&bcf).is_err() {
        bcf.push_str(".bcf");
    }
    let base = bcf.strip_suffix(".bcf").unwrap_or(&bcf).to_string();
    let opt = |k: &str| opts.iter().rev().find(|(o, _)| o == k).map(|(_, v)| v.clone());
    let bbl_name = opt("output_file").unwrap_or_else(|| format!("{}.bbl", base));
    let blg_name = match opt("logfile") {
        Some(l) => format!("{}.blg", l.trim_end_matches(".blg")),
        None => format!("{}.blg", bbl_name.strip_suffix(".bbl").unwrap_or(&base)),
    };
    let bytes = match std::fs::read(&bcf) {
        Ok(b) => b,
        Err(_) => {
            let msg = format!("ERROR - Cannot find control file '{}'! - Did latex run successfully on your .tex file before you ran biber?\n", bcf);
            let _ = std::fs::write(&blg_name, &msg);
            eprint!("{}", msg);
            return ExitCode::from(2);
        }
    };
    let _unused: HashMap<String, Vec<u8>> = HashMap::new();
    let input = RunInput { bcf_name: &bcf, bcf: &bytes, options: &opts };
    let out = run(&input, &Fs, None);
    if bbl_name == "-" {
        use std::io::Write;
        let _ = std::io::stdout().write_all(&out.bbl);
    } else if let Err(e) = std::fs::write(&bbl_name, &out.bbl) {
        eprintln!("biber-rs: cannot write {}: {}", bbl_name, e);
    }
    let _ = std::fs::write(&blg_name, &out.blg);
    if opt("quiet").is_none() {
        for l in out.blg.lines() {
            if l.contains("WARN - ") || l.contains("ERROR - ") {
                eprintln!("{}", l);
            }
        }
    }
    ExitCode::from(out.exit as u8)
}
