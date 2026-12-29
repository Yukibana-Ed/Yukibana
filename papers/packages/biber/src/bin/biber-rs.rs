//! `biber-rs`: biber's command line over the Rust port. Reads the .bcf (or,
//! in tool mode, the data source) and data files from the file system and
//! writes the output and .blg where biber would.

use std::process::ExitCode;

use biber::{FileSource, RunInput, run};

struct Fs;

impl FileSource for Fs {
    fn read(&self, name: &str) -> Option<Vec<u8>> {
        std::fs::read(name).ok()
    }
}

/// How an option takes its value (Getopt::Long specs of bin/biber).
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    /// `name`: a flag.
    Flag,
    /// `name=s`: a required value.
    Str,
    /// `name+`: a counter.
    Incr,
    /// `name:s@` / `name:80`: an optional value (with a default).
    Opt(&'static str),
}

/// bin/biber's options: names (the first is canonical) and kind.
const SPEC: &[(&[&str], Kind)] = &[
    (&["annotation_marker", "annotation-marker"], Kind::Str),
    (&["bibencoding"], Kind::Str),
    (&["bblencoding"], Kind::Str),
    (&["bblsafechars"], Kind::Flag),
    (&["bblsafecharsset"], Kind::Str),
    (&["cache"], Kind::Flag),
    (&["clrmacros"], Kind::Flag),
    (&["collate_options", "collate-options", "c"], Kind::Str),
    (&["configfile", "g"], Kind::Str),
    (&["convert_control", "convert-control"], Kind::Flag),
    (&["debug", "D"], Kind::Flag),
    (&["decodecharsset"], Kind::Str),
    (&["dieondatamodel"], Kind::Flag),
    (&["dieonwarning", "die-on-warning"], Kind::Flag),
    (&["dot_include", "dot-include"], Kind::Opt("")),
    (&["fastsort", "f"], Kind::Flag),
    (&["fixinits"], Kind::Flag),
    (&["glob_datasources", "glob-datasources"], Kind::Flag),
    (&["help", "h", "?"], Kind::Flag),
    (&["input_directory", "input-directory"], Kind::Str),
    (&["input_encoding", "input-encoding", "e"], Kind::Str),
    (&["input_format", "input-format"], Kind::Str),
    (&["isbn10"], Kind::Flag),
    (&["isbn13"], Kind::Flag),
    (&["isbn_normalise", "isbn-normalise"], Kind::Flag),
    (&["listsep"], Kind::Str),
    (&["logfile"], Kind::Str),
    (&["mincrossrefs", "m"], Kind::Str),
    (&["named_annotation_marker", "named-annotation-marker"], Kind::Str),
    (&["namesep"], Kind::Str),
    (&["no_bblxml_schema", "no-bblxml-schema"], Kind::Flag),
    (&["no_bltxml_schema", "no-bltxml-schema"], Kind::Flag),
    (&["noconf"], Kind::Flag),
    (&["no_default_datamodel", "no-default-datamodel"], Kind::Flag),
    (&["nodieonerror"], Kind::Flag),
    (&["nolog"], Kind::Flag),
    (&["nostdmacros"], Kind::Flag),
    (&["onlylog"], Kind::Flag),
    (&["others_string", "others-string"], Kind::Str),
    (&["outfile"], Kind::Str),
    (&["outformat"], Kind::Str),
    (&["output_align", "output-align"], Kind::Flag),
    (&["output_all_macrodefs", "output-all-macrodefs"], Kind::Flag),
    (&["output_annotation_marker", "output-annotation-marker"], Kind::Str),
    (&["output_directory", "output-directory"], Kind::Str),
    (&["output_encoding", "output-encoding", "E"], Kind::Str),
    (&["output_fieldcase", "output-fieldcase"], Kind::Str),
    (&["output_field_order", "output-field-order"], Kind::Str),
    (&["output_field_replace", "output-field-replace"], Kind::Str),
    (&["output_file", "output-file", "O"], Kind::Str),
    (&["output_format", "output-format"], Kind::Str),
    (&["output_indent", "output-indent"], Kind::Str),
    (&["output_legacy_dates", "output-legacy-dates"], Kind::Flag),
    (&["output_listsep", "output-listsep"], Kind::Str),
    (&["output_macro_fields", "output-macro-fields"], Kind::Str),
    (&["output_named_annotation_marker", "output-named-annotation-marker"], Kind::Str),
    (&["output_namesep", "output-namesep"], Kind::Str),
    (&["output_no_macrodefs", "output-no-macrodefs"], Kind::Flag),
    (&["output_resolve", "output-resolve"], Kind::Flag),
    (&["output_resolve_xdata", "output-resolve-xdata"], Kind::Flag),
    (&["output_resolve_crossrefs", "output-resolve-crossrefs"], Kind::Flag),
    (&["output_resolve_sets", "output-resolve-sets"], Kind::Flag),
    (&["output_safechars", "output-safechars"], Kind::Flag),
    (&["output_safecharsset", "output-safecharsset"], Kind::Str),
    (&["output_xdatamarker", "output-xdatamarker"], Kind::Str),
    (&["output_xdatasep", "output-xdatasep"], Kind::Str),
    (&["output_xname", "output-xname"], Kind::Flag),
    (&["output_xnamesep", "output-xnamesep"], Kind::Str),
    (&["quiet", "q"], Kind::Incr),
    (&["recodedata"], Kind::Str),
    (&["noremove_tmp_dir", "noremove-tmp-dir"], Kind::Flag),
    (&["noskipduplicates"], Kind::Flag),
    (&["noxname"], Kind::Flag),
    (&["show_tmp_dir", "show-tmp-dir"], Kind::Flag),
    (&["sortdebug"], Kind::Flag),
    (&["sortcase"], Kind::Str),
    (&["sortlocale", "l"], Kind::Str),
    (&["sortupper"], Kind::Str),
    (&["ssl-nointernalca"], Kind::Flag),
    (&["ssl-noverify-host"], Kind::Flag),
    (&["strip_comments", "strip-comments"], Kind::Flag),
    (&["tool"], Kind::Flag),
    (&["tool_align", "tool-align"], Kind::Flag),
    (&["tool_config", "tool-config"], Kind::Flag),
    (&["tool_fieldcase", "tool-fieldcase"], Kind::Str),
    (&["tool_noremove_missing_dependants", "tool-noremove-missing-dependants"], Kind::Flag),
    (&["tool_indent", "tool-indent"], Kind::Str),
    (&["tool_resolve", "tool-resolve"], Kind::Flag),
    (&["trace", "T"], Kind::Flag),
    (&["u"], Kind::Flag),
    (&["U"], Kind::Flag),
    (&["validate_bblxml", "validate-bblxml"], Kind::Flag),
    (&["validate_bltxml", "validate-bltxml"], Kind::Flag),
    (&["validate_config", "validate-config"], Kind::Flag),
    (&["validate_control", "validate-control"], Kind::Flag),
    (&["validate_datamodel", "validate-datamodel", "V"], Kind::Flag),
    (&["version", "v"], Kind::Flag),
    (&["winunicode", "W"], Kind::Flag),
    (&["wraplines", "w"], Kind::Opt("80")),
    (&["xdatamarker"], Kind::Str),
    (&["xdatasep"], Kind::Str),
    (&["xnamesep"], Kind::Str),
    (&["xsvsep"], Kind::Str),
    // biber-rs's own: the biber version to emulate
    (&["biber_version", "biber-version"], Kind::Str),
    // biber-rs's own: the TeX Live year whose biber to emulate
    (&["texlive_year", "texlive-year"], Kind::Str),
];

/// Find an option by name, exact or a unique prefix (Getopt::Long's
/// auto_abbrev; single-letter names are case-sensitive, others not).
fn lookup(name: &str) -> Option<(&'static str, Kind)> {
    for (names, k) in SPEC {
        if names.contains(&name) {
            return Some((names[0], *k));
        }
    }
    let lname = name.to_lowercase();
    let hits: Vec<(&'static str, Kind)> = SPEC.iter().filter(|(ns, _)| ns.iter().any(|n| n.len() > 1 && n.to_lowercase().starts_with(&lname))).map(|(ns, k)| (ns[0], *k)).collect();
    if hits.len() == 1 { Some(hits[0]) } else { None }
}

fn die(msg: &str) -> ExitCode {
    eprintln!("{}", msg);
    ExitCode::from(2)
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut opts: Vec<(String, String)> = Vec::new();
    let mut files: Vec<String> = Vec::new();
    let mut i = 0;
    let mut quiet = 0;
    while i < args.len() {
        let a = &args[i];
        i += 1;
        if a == "--" {
            files.extend(args[i..].iter().cloned());
            break;
        }
        let Some(o) = a.strip_prefix("--").or_else(|| a.strip_prefix('-').filter(|s| !s.is_empty())) else {
            files.push(a.clone());
            continue;
        };
        let (name, val) = match o.split_once('=') {
            Some((n, v)) => (n, Some(v.to_string())),
            None => (o, None),
        };
        let Some((canon, kind)) = lookup(name) else {
            return die(&format!("Unknown option: {}", name));
        };
        let value = match kind {
            Kind::Flag => "1".to_string(),
            Kind::Incr => {
                quiet += 1;
                quiet.to_string()
            }
            Kind::Str => match val {
                Some(v) => v,
                None if i < args.len() => {
                    i += 1;
                    args[i - 1].clone()
                }
                None => return die(&format!("Option {} requires an argument", name)),
            },
            Kind::Opt(d) => match val {
                Some(v) => v,
                None if i < args.len() && !args[i].starts_with('-') => {
                    i += 1;
                    args[i - 1].clone()
                }
                None => d.to_string(),
            },
        };
        opts.push((canon.to_string(), value));
    }
    let has = |o: &[(String, String)], k: &str| o.iter().any(|(n, _)| n == k);
    let get = |o: &[(String, String)], k: &str| o.iter().rev().find(|(n, _)| n == k).map(|(_, v)| v.clone());
    if has(&opts, "help") {
        println!("Usage: biber-rs [options] file[.bcf]\n       biber-rs [options] --tool <datasource>");
        return ExitCode::SUCCESS;
    }
    if has(&opts, "version") {
        println!("biber version: 2.24 (biber-rs)");
        return ExitCode::SUCCESS;
    }
    if has(&opts, "tool_config") {
        println!("biber-tool.conf (built into biber-rs)");
        return ExitCode::SUCCESS;
    }
    if files.is_empty() {
        return die("Usage: biber-rs [options] file[.bcf]");
    }
    // legacy aliases and shortcuts
    let mut o2: Vec<(String, String)> = Vec::new();
    for (k, v) in opts {
        let (k, v) = match k.as_str() {
            "tool_align" => ("output_align".to_string(), v),
            "tool_fieldcase" => ("output_fieldcase".to_string(), v),
            "tool_indent" => ("output_indent".to_string(), v),
            "tool_resolve" => ("output_resolve".to_string(), v),
            "bibencoding" => ("input_encoding".to_string(), v),
            "bblencoding" => ("output_encoding".to_string(), v),
            "bblsafechars" => ("output_safechars".to_string(), v),
            "bblsafecharsset" => ("output_safecharsset".to_string(), v),
            "outfile" => ("output_file".to_string(), v),
            "outformat" => ("output_format".to_string(), v),
            "u" => ("input_encoding".to_string(), "UTF-8".to_string()),
            "U" => ("output_encoding".to_string(), "UTF-8".to_string()),
            _ => (k, v),
        };
        if k == "output_resolve" {
            for r in ["output_resolve_xdata", "output_resolve_crossrefs", "output_resolve_sets"] {
                o2.push((r.to_string(), "1".to_string()));
            }
            continue;
        }
        if k == "output_macro_fields" {
            eprintln!("Biber: Deprecated option 'output-macro-fields' - no longer needed as macros are auto-detected on output");
        }
        o2.push((k, v));
    }
    let mut opts = o2;
    let tool = has(&opts, "tool");
    for (k, v) in opts.iter() {
        if k == "collate_options" && !v.split_once('=').is_some_and(|(a, _)| !a.is_empty() && a.chars().all(|c| c.is_alphanumeric() || c == '_')) {
            return die(&format!("Biber: Invalid collation option '{}': use --collate-options key=value, once for each option", v));
        }
    }
    if let Some(of) = get(&opts, "output_format") {
        if !["bbl", "dot", "bibtex", "biblatexml", "bblxml"].contains(&of.as_str()) {
            return die(&format!("Biber: Unknown output format '{}', must be one of 'bbl', 'dot', 'bibtex', 'biblatexml', 'bblxml'", of));
        }
        if of == "bblxml" || of == "dot" {
            eprintln!("Biber: Deprecated output format '{}' - this will be removed in a future version", of);
        }
        if tool && of != "bibtex" && of != "biblatexml" {
            return die("Biber: Output format in tool mode must be one of 'bibtex' or 'biblatexml'");
        }
        if of == "bblxml" {
            return die("biber-rs: output format 'bblxml' is not supported");
        }
    }
    if tool && !has(&opts, "input_format") {
        if files[0].ends_with(".bib") {
            opts.push(("input_format".into(), "bibtex".into()));
        } else if files[0].ends_with(".bltxml") {
            opts.push(("input_format".into(), "biblatexml".into()));
        }
    }
    let output_format = get(&opts, "output_format").unwrap_or_else(|| if tool { "bibtex".into() } else { "bbl".into() });
    if has(&opts, "isbn10") && has(&opts, "isbn13") {
        return die("Biber: Select only one of 'isbn10' or 'isbn13' but not both");
    }
    if let Some(ind) = get(&opts, "output_indent") {
        let d = ind.strip_suffix('t').unwrap_or(&ind);
        if d.is_empty() || !d.chars().all(|c| c.is_ascii_digit()) {
            return die("Biber: Invalid non-numeric argument for 'output_indent' option!");
        }
    }
    if has(&opts, "dot_include") {
        if output_format != "dot" {
            return die("Biber: DOT output format specified but output format is not DOT!");
        }
        for (k, v) in &opts {
            if k == "dot_include" {
                for g in v.split(',').filter(|g| !g.is_empty()) {
                    if !["section", "field", "crossref", "xref", "xdata", "related"].contains(&g.to_lowercase().as_str()) {
                        return die(&format!("Biber: '{}' is an invalid output type for DOT output", g));
                    }
                }
            }
        }
    }
    if has(&opts, "input_format") && !tool {
        return die("Biber: 'input_format' option is only valid in tool mode");
    }
    if let Some(f) = get(&opts, "input_format") {
        if !["bibtex", "biblatexml", ""].contains(&f.to_lowercase().as_str()) {
            return die(&format!("Biber: {} is an invalid input format in tool mode", f));
        }
    }
    if let Some(fc) = get(&opts, "output_fieldcase") {
        if !["upper", "lower", "title"].contains(&fc.to_lowercase().as_str()) {
            return die("Biber: Invalid argument for 'output_fieldcase' option - must be one of 'upper', 'lower' or 'title'!");
        }
    }
    let arg0 = files[0].clone();
    let input_name = if tool {
        arg0.clone()
    } else if arg0.ends_with(".bcf") {
        arg0.clone()
    } else {
        format!("{}.bcf", arg0)
    };
    // output and log names
    let swap_ext = |s: &str, new: &str| -> String {
        let cut = match s.rfind(['.', '/', '\\']) {
            Some(p) if s[p..].starts_with('.') => p,
            _ => s.len(),
        };
        format!("{}{}", &s[..cut], new)
    };
    let outdir = get(&opts, "output_directory");
    let in_outdir = |p: String| -> String {
        match &outdir {
            Some(d) if p != "-" => format!("{}/{}", d.trim_end_matches('/'), p.rsplit('/').next().unwrap_or(&p)),
            _ => p,
        }
    };
    let outfile = match get(&opts, "output_file") {
        Some(f) => f,
        None if tool => swap_ext(&arg0, if output_format == "biblatexml" { "_bibertool.bltxml" } else { "_bibertool.bib" }),
        None => match output_format.as_str() {
            "dot" => format!("{}dot", input_name.strip_suffix("bcf").unwrap_or(&input_name)),
            "bibtex" => swap_ext(&input_name, "_biber.bib"),
            "biblatexml" => {
                return die(&format!("ERROR - output_format option '{}' only makes sense in tool mode (--tool)", output_format));
            }
            _ => format!("{}bbl", input_name.strip_suffix("bcf").unwrap_or(&input_name)),
        },
    };
    let outfile = in_outdir(outfile);
    let blg = match get(&opts, "logfile") {
        Some(l) => Some(format!("{}.blg", l.strip_suffix(".blg").unwrap_or(&l))),
        None => Some(format!("{}.blg", input_name.strip_suffix(".bcf").unwrap_or(&input_name))),
    };
    let blg = if has(&opts, "nolog") { None } else { blg.map(in_outdir) };
    let bytes = if tool {
        Vec::new()
    } else {
        match std::fs::read(&input_name) {
            Ok(b) => b,
            Err(_) => {
                let msg = format!("ERROR - Cannot find control file '{}'! - Did latex run successfully on your .tex file before you ran biber?\n", input_name);
                if let Some(b) = &blg {
                    let _ = std::fs::write(b, format!("[0] Biber.pm:1> {}", msg));
                }
                print!("{}", msg);
                return ExitCode::from(2);
            }
        }
    };
    let input = RunInput { bcf_name: &input_name, bcf: &bytes, options: &opts };
    let out = run(&input, &Fs, None);
    if out.bbl_deleted {
        if outfile != "-" {
            let _ = std::fs::remove_file(&outfile);
        }
    } else if !out.bbl_written {
        // biber stopped before it opened the output
    } else if outfile == "-" {
        use std::io::Write;
        let _ = std::io::stdout().write_all(&out.bbl);
    } else if let Err(e) = std::fs::write(&outfile, &out.bbl) {
        eprintln!("biber-rs: cannot write {}: {}", outfile, e);
    }
    if let Some(b) = &blg {
        let _ = std::fs::write(b, &out.blg);
    }
    if quiet == 0 && !has(&opts, "onlylog") {
        for l in out.blg.lines() {
            let l = l.split_once("> ").map(|(_, r)| r).unwrap_or(l);
            println!("{}", l);
        }
    } else if quiet == 1 {
        for l in out.blg.lines() {
            if l.contains("ERROR - ") {
                println!("{}", l.split_once("> ").map(|(_, r)| r).unwrap_or(l));
            }
        }
    }
    ExitCode::from(out.exit as u8)
}
