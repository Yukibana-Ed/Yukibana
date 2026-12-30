//! Control-file regression set: .bcf files LaTeX stopped writing, or that
//! libxml2 rejects for other reasons (and some it accepts), whose WARN/ERROR
//! lines, exit status and effect on an existing .bbl (rewritten, or deleted
//! as biber deletes it) must equal biber 2.24's. Each case is
//! `tests/diagnostics/bcf/all.bcf` changed by `control/cases/<case>.edit`;
//! expected outputs are in `control/expected/` (made by the oracle with `make-expected.sh`, whose
//! edit operations `apply_edit` mirrors).

use std::collections::HashMap;
use std::path::Path;

use biber::{OutputFile, RunInput, run};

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

/// `\n`, `\t`, `\\` and `\u{HEX}` escapes of an edit argument.
fn unescape(s: &str) -> String {
    let mut out = String::new();
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match it.next() {
            Some('n') => out.push('\n'),
            Some('t') => out.push('\t'),
            Some('\\') => out.push('\\'),
            Some('u') => {
                assert_eq!(it.next(), Some('{'));
                let hex: String = it.by_ref().take_while(|c| *c != '}').collect();
                out.push(char::from_u32(u32::from_str_radix(&hex, 16).expect("hex")).expect("char"));
            }
            other => panic!("bad escape {other:?}"),
        }
    }
    out
}

/// `base` changed as the edit `spec` says (the operations of make-expected.sh).
fn apply_edit(spec: &str, base: &[u8]) -> Vec<u8> {
    let mut lines: Vec<&str> = spec.split('\n').collect();
    if lines.last() == Some(&"") {
        lines.pop();
    }
    let (op, first) = match lines[0].split_once(' ') {
        Some((o, a)) => (o, Some(a)),
        None => (lines[0], None),
    };
    let args: Vec<&str> = first.into_iter().chain(lines[1..].iter().copied()).collect();
    match op {
        "truncate" => base[..args[0].parse::<usize>().expect("length")].to_vec(),
        "whole" => unescape(args.first().copied().unwrap_or("")).into_bytes(),
        "append" => [base, unescape(args[0]).as_bytes()].concat(),
        "replace" => {
            let (from, to) = (unescape(args[0]), unescape(args[1]));
            let text = String::from_utf8(base.to_vec()).expect("utf-8 base");
            assert!(text.contains(&from), "{from} not in all.bcf");
            text.replacen(&from, &to, 1).into_bytes()
        }
        _ => panic!("unknown edit {op}"),
    }
}

#[test]
fn control_files_match_biber() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/control");
    let base = std::fs::read(dir.join("../diagnostics/bcf/all.bcf")).expect("all.bcf");
    let mut names: Vec<String> = std::fs::read_dir(dir.join("cases"))
        .expect("cases dir")
        .filter_map(|e| e.ok()?.file_name().to_str()?.strip_suffix(".edit").map(str::to_string))
        .collect();
    names.sort();
    assert!(!names.is_empty());
    let mut failures = Vec::new();
    for name in &names {
        let expected = |ext: &str| std::fs::read(dir.join("expected").join(format!("{name}.{ext}"))).ok();
        let spec = std::fs::read_to_string(dir.join("cases").join(format!("{name}.edit"))).expect("edit");
        let bcf = apply_edit(&spec, &base);
        let mut files: HashMap<String, Vec<u8>> = HashMap::new();
        files.insert("test.bib".into(), std::fs::read(dir.join("test.bib")).expect("test.bib"));
        files.insert("main.bcf".into(), bcf.clone());
        let out = run(&RunInput { bcf_name: "main.bcf", bcf: &bcf, options: &[] }, &files, None);

        let want_warn: Vec<String> = String::from_utf8_lossy(&expected("warn").unwrap_or_default()).lines().map(str::to_string).collect();
        let want_exit: i32 = String::from_utf8_lossy(&expected("exit").expect("exit")).trim().parse().expect("exit status");
        // the case ran next to a stale main.bbl
        let got_bbl = match out.output {
            OutputFile::Written => Some(out.bbl.clone()),
            OutputFile::Kept => Some(b"stale\n".to_vec()),
            OutputFile::Deleted => None,
        };
        let got_warn = warn_lines(&out.blg);
        let mut why = Vec::new();
        if got_warn != want_warn {
            why.push(format!("warnings\n  want: {want_warn:#?}\n  got:  {got_warn:#?}"));
        }
        if out.exit != want_exit {
            why.push(format!("exit {} -> {}", want_exit, out.exit));
        }
        if got_bbl != expected("bbl") {
            why.push(format!(".bbl ({:?})", out.output));
        }
        if !why.is_empty() {
            failures.push(format!("{name}: {}", why.join("; ")));
        }
    }
    assert!(failures.is_empty(), "{} of {} cases differ from biber:\n{}", failures.len(), names.len(), failures.join("\n"));
}
