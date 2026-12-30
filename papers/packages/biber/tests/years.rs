//! Regression set for the older TeX Live years: `tests/years/<year>/` holds
//! the `.bcf` that year's biblatex made from `tests/years/main.tex` (with
//! `refs.bib`), and what that year's biber wrote for it, `expected.bbl` and
//! `expected.warn` (its WARN/ERROR lines, sorted). Each is run with the year
//! pinned, as Papers does. `tests/years/mismatch/` is the 2020 `.bcf` given
//! to TeX Live 2025's biber, which refuses it. `tests/years/cases/<case>/`
//! are documents for what older bibers do differently (extratitleyear from
//! a name labeltitle, page range counts, Text::BibTeX 0.x messages, name
//! checks, the decoded buffer's layout), with `<year>/` as above; there the
//! temporary copy of the .bib that biber before 2.24 names is `<TMP>`.
//! `regen.sh` remakes them all.

use std::collections::HashMap;
use std::path::Path;

use biber::run::{run, RunInput};

fn warn_lines(blg: &str) -> Vec<String> {
    let tmp = regex::Regex::new(r"[^ ]*biber_tmp_[^/ ]+/[0-9a-f]+_[0-9]+\.utf8").expect("static");
    let mut v: Vec<String> = blg
        .lines()
        .filter_map(|l| {
            let m = l.split_once("> ").map_or(l, |(_, r)| r);
            (m.starts_with("WARN - ") || m.starts_with("ERROR - ")).then(|| tmp.replace_all(m, "<TMP>").into_owned())
        })
        .collect();
    v.sort();
    v
}

/// Runs `bcf` with `refs.bib` and TeX Live `year` pinned, and compares with
/// the expected files in `dir`.
fn check(root: &Path, bcf: &Path, dir: &Path, year: &str) -> Result<(), String> {
    let read = |p: &Path| std::fs::read(p).map_err(|e| format!("{}: {e}", p.display()));
    let mut files: HashMap<String, Vec<u8>> = HashMap::new();
    files.insert("refs.bib".into(), read(&root.join("refs.bib"))?);
    let bcf = read(bcf)?;
    let options = [("texlive_year".to_string(), year.to_string())];
    let out = run(&RunInput { bcf_name: "main.bcf", bcf: &bcf, options: &options }, &files, None);
    let want = read(&dir.join("expected.bbl"))?;
    let mut why = Vec::new();
    if out.bbl != want {
        let (g, w) = (String::from_utf8_lossy(&out.bbl), String::from_utf8_lossy(&want));
        let line = g.lines().zip(w.lines()).position(|(a, b)| a != b).map_or(g.lines().count().min(w.lines().count()), |i| i);
        why.push(format!("bbl differs from line {}: got {:?}, want {:?}", line + 1, g.lines().nth(line), w.lines().nth(line)));
    }
    let want_warn: Vec<String> = std::fs::read_to_string(dir.join("expected.warn")).unwrap_or_default().lines().map(str::to_string).collect();
    let got_warn = warn_lines(&out.blg);
    if got_warn != want_warn {
        why.push(format!("warnings: got {got_warn:?}, want {want_warn:?}"));
    }
    if let Ok(exit) = std::fs::read_to_string(dir.join("expected.exit")) {
        if exit.trim() != out.exit.to_string() {
            why.push(format!("exit: got {}, want {}", out.exit, exit.trim()));
        }
    }
    if why.is_empty() { Ok(()) } else { Err(why.join("; ")) }
}

#[test]
fn years_regression_set() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/years");
    let mut failures = Vec::new();
    for year in ["2020", "2021", "2022", "2023", "2024", "2025"] {
        let dir = root.join(year);
        if let Err(e) = check(&root, &dir.join("main.bcf"), &dir, year) {
            failures.push(format!("{year}: {e}"));
        }
    }
    let mismatch = root.join("mismatch");
    if let Err(e) = check(&root, &root.join("2020/main.bcf"), &mismatch, "2025") {
        failures.push(format!("mismatch: {e}"));
    }
    assert!(failures.is_empty(), "{} cases fail:\n{}", failures.len(), failures.join("\n"));
}

#[test]
fn years_cases() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/years/cases");
    let mut failures = Vec::new();
    let mut cases: Vec<_> = std::fs::read_dir(&root).expect("cases").filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.is_dir()).collect();
    cases.sort();
    assert!(!cases.is_empty());
    for case in &cases {
        for year in ["2020", "2021", "2022", "2023", "2024", "2025"] {
            let dir = case.join(year);
            if let Err(e) = check(case, &dir.join("main.bcf"), &dir, year) {
                failures.push(format!("{} {year}: {e}", case.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()));
            }
        }
    }
    assert!(failures.is_empty(), "{} cases fail:\n{}", failures.len(), failures.join("\n"));
}

/// A control file that LaTeX stopped writing part way: biber deletes the
/// .bbl and says so, in every year.
#[test]
fn truncated_control_file_deletes_the_bbl() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/years");
    let mut files: HashMap<String, Vec<u8>> = HashMap::new();
    files.insert("refs.bib".into(), std::fs::read(root.join("refs.bib")).expect("refs.bib"));
    for year in ["2020", "2021", "2022", "2023", "2024", "2025", "2026"] {
        let bcf = std::fs::read(root.join(if year == "2026" { "2025" } else { year }).join("main.bcf")).expect("bcf");
        let cut = &bcf[..bcf.len() / 2];
        let options = [("texlive_year".to_string(), year.to_string())];
        let out = run(&RunInput { bcf_name: "main.bcf", bcf: cut, options: &options }, &files, None);
        assert_eq!(out.exit, 2, "{year}");
        assert_eq!(out.output, biber::OutputFile::Deleted, "{year}");
        assert_eq!(warn_lines(&out.blg), vec!["ERROR - main.bcf is malformed, last biblatex run probably failed. Deleted main.bbl".to_string()], "{year}");
    }
}
