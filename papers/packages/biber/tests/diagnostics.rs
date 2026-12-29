//! Diagnostics regression set: messy .bib files (syntax errors, bad
//! encodings, names, inheritance) whose WARN/ERROR lines, exit status and
//! .bbl must equal biber 2.24's. Inputs are `tests/diagnostics/cases`,
//! expected outputs `tests/diagnostics/expected` (made by the oracle with
//! `make-expected.sh`).
//!
//! The same cases for the TeX Live years before 2026 are in
//! `tests/diagnostics/years/<year>/`: `.bcf` files made by that year's
//! biblatex and what that year's biber wrote (`make-expected-years.sh`),
//! run with the year pinned; their warnings are compared sorted, with
//! biber's temporary copy of the .bib and Perl source locations normalised.
//! `years/gaps.txt` lists the cases known to differ, with why.

use std::collections::HashMap;
use std::path::Path;

use biber::{RunInput, run};

/// The WARN/ERROR lines of a .blg, without the `[ms] File.pm:NN> ` prefix.
fn warn_lines(blg: &str) -> Vec<String> {
    blg.lines()
        .filter_map(|l| {
            let rest = l.strip_prefix('[')?;
            let (_, rest) = rest.split_once("> ")?;
            (rest.starts_with("WARN - ") || rest.starts_with("ERROR - ")).then(|| rest.to_string())
        })
        .collect()
}

/// `--name=value` options as `run` takes them (`name` with `_`; flags "1").
fn parse_opts(text: &str) -> Vec<(String, String)> {
    text.lines()
        .filter_map(|l| l.trim().strip_prefix("--"))
        .map(|o| match o.split_once('=') {
            Some((n, v)) => (n.replace('-', "_"), v.to_string()),
            None => (o.replace('-', "_"), "1".to_string()),
        })
        .collect()
}

#[test]
fn diagnostics_match_biber() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/diagnostics");
    let mut names: Vec<String> = std::fs::read_dir(dir.join("cases"))
        .expect("cases dir")
        .filter_map(|e| e.ok()?.file_name().to_str()?.strip_suffix(".bib").map(str::to_string))
        .collect();
    names.sort();
    assert!(!names.is_empty());
    let mut failures = Vec::new();
    for name in &names {
        let case = |ext: &str| std::fs::read(dir.join("cases").join(format!("{name}.{ext}"))).ok();
        let expected = |ext: &str| std::fs::read(dir.join("expected").join(format!("{name}.{ext}"))).ok();
        let mode = case("mode").map(|m| String::from_utf8_lossy(&m).trim().to_string()).unwrap_or_else(|| "all".into());
        let bcf = std::fs::read(dir.join("bcf").join(format!("{mode}.bcf"))).expect("bcf");
        let opts = parse_opts(&String::from_utf8_lossy(&case("opts").unwrap_or_default()));
        let mut files: HashMap<String, Vec<u8>> = HashMap::new();
        files.insert("test.bib".into(), case("bib").expect("bib"));
        let out = run(&RunInput { bcf_name: "main.bcf", bcf: &bcf, options: &opts }, &files, None);

        let want_warn: Vec<String> = String::from_utf8_lossy(&expected("warn").unwrap_or_default()).lines().map(str::to_string).collect();
        let want_exit: i32 = String::from_utf8_lossy(&expected("exit").expect("exit")).trim().parse().expect("exit status");
        let want_bbl = expected("bbl");
        let got_bbl = (out.output == biber::OutputFile::Written).then(|| out.bbl.clone());
        let got_warn = warn_lines(&out.blg);
        let mut why = Vec::new();
        if got_warn != want_warn {
            why.push(format!("warnings\n  want: {want_warn:#?}\n  got:  {got_warn:#?}"));
        }
        if out.exit != want_exit {
            why.push(format!("exit {} -> {}", want_exit, out.exit));
        }
        if got_bbl != want_bbl {
            why.push(".bbl".to_string());
        }
        if !why.is_empty() {
            failures.push(format!("{name}: {}", why.join("; ")));
        }
    }
    assert!(failures.is_empty(), "{} of {} cases differ from biber:\n{}", failures.len(), names.len(), failures.join("\n"));
}

/// The WARN/ERROR lines of a .blg as `make-expected-years.sh` writes them:
/// sorted, the temporary UTF-8 copy older bibers name written `<TMP>` and Perl
/// source locations ` at <perl-source>`.
fn normalised_warn_lines(blg: &str) -> Vec<String> {
    let tmp = regex::Regex::new(r"[^ ]*biber_tmp_[^/ ]+/[0-9a-f]+_[0-9]+\.utf8").expect("static");
    let src = regex::Regex::new(r" at /[^ ]*/inc/lib/[^ ]+ line [0-9]+\.?").expect("static");
    let mut v: Vec<String> = warn_lines(blg).iter().map(|l| src.replace_all(&tmp.replace_all(l, "<TMP>"), " at <perl-source>").into_owned()).collect();
    v.sort();
    v
}

#[test]
fn diagnostics_match_older_bibers() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/diagnostics");
    let gaps: Vec<String> = std::fs::read_to_string(dir.join("years/gaps.txt"))
        .unwrap_or_default()
        .lines()
        .filter(|l| !l.starts_with('#') && !l.trim().is_empty())
        .filter_map(|l| l.split_whitespace().next().map(str::to_string))
        .collect();
    let mut failures = Vec::new();
    let mut count = 0;
    for year in ["2020", "2021", "2022", "2024", "2025"] {
        let ydir = dir.join("years").join(year);
        let mut names: Vec<String> = std::fs::read_dir(ydir.join("expected"))
            .expect("expected dir")
            .filter_map(|e| e.ok()?.file_name().to_str()?.strip_suffix(".exit").map(str::to_string))
            .filter(|n| !gaps.contains(n))
            .collect();
        names.sort();
        assert!(!names.is_empty());
        for name in &names {
            count += 1;
            let case = |ext: &str| std::fs::read(dir.join("cases").join(format!("{name}.{ext}"))).ok();
            let expected = |ext: &str| std::fs::read(ydir.join("expected").join(format!("{name}.{ext}"))).ok();
            let mode = case("mode").map(|m| String::from_utf8_lossy(&m).trim().to_string()).unwrap_or_else(|| "all".into());
            let bcf = std::fs::read(ydir.join("bcf").join(format!("{mode}.bcf"))).expect("bcf");
            let mut opts = parse_opts(&String::from_utf8_lossy(&case("opts").unwrap_or_default()));
            opts.push(("texlive_year".to_string(), year.to_string()));
            let mut files: HashMap<String, Vec<u8>> = HashMap::new();
            files.insert("test.bib".into(), case("bib").expect("bib"));
            let out = run(&RunInput { bcf_name: "main.bcf", bcf: &bcf, options: &opts }, &files, None);
            let want_warn: Vec<String> = String::from_utf8_lossy(&expected("warn").unwrap_or_default()).lines().map(str::to_string).collect();
            let want_exit: i32 = String::from_utf8_lossy(&expected("exit").expect("exit")).trim().parse().expect("exit status");
            let mut why = Vec::new();
            let got_warn = normalised_warn_lines(&out.blg);
            if got_warn != want_warn {
                why.push(format!("warnings\n  want: {want_warn:#?}\n  got:  {got_warn:#?}"));
            }
            if out.exit != want_exit {
                why.push(format!("exit {} -> {}", want_exit, out.exit));
            }
            // Old bibers leave an empty .bbl where they stopped before writing.
            let want_bbl = expected("bbl").filter(|b| !b.is_empty());
            let got_bbl = (out.output == biber::OutputFile::Written).then(|| out.bbl.clone()).filter(|b| !b.is_empty());
            if got_bbl != want_bbl {
                why.push(".bbl".to_string());
            }
            if !why.is_empty() {
                failures.push(format!("{year} {name}: {}", why.join("; ")));
            }
        }
    }
    assert!(failures.is_empty(), "{} of {} cases differ from their year's biber:\n{}", failures.len(), count, failures.join("\n"));
}
