//! Regression set for labels, names, uniqueness, sorting, collation and
//! transliteration: each directory under `tests/labels/` holds a `.bcf`
//! made by biblatex (TeX Live 2026), its `.bib` files, and what biber 2.24
//! wrote for them: `expected.bbl` and `expected.warn` (its WARN/ERROR
//! lines, sorted). `main.tex` is the document the `.bcf` came from.

use std::collections::HashMap;
use std::path::Path;

use biber::run::{run, RunInput};

fn warn_lines(blg: &str) -> Vec<String> {
    let mut v: Vec<String> = blg
        .lines()
        .filter_map(|l| {
            let m = l.split_once("> ").map_or(l, |(_, r)| r);
            (m.starts_with("WARN - ") || m.starts_with("ERROR - ")).then(|| m.to_string())
        })
        .collect();
    v.sort();
    v
}

fn check(dir: &Path) -> Result<(), String> {
    let mut files: HashMap<String, Vec<u8>> = HashMap::new();
    for e in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
        let p = e.map_err(|e| e.to_string())?.path();
        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
        if name.ends_with(".bib") || name.ends_with(".bcf") {
            files.insert(name, std::fs::read(&p).map_err(|e| e.to_string())?);
        }
    }
    let bcf = files.get("main.bcf").cloned().ok_or("no main.bcf")?;
    let out = run(&RunInput { bcf_name: "main.bcf", bcf: &bcf, options: &[] }, &files, None);
    let want = std::fs::read(dir.join("expected.bbl")).map_err(|e| e.to_string())?;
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
    if why.is_empty() { Ok(()) } else { Err(why.join("; ")) }
}

#[test]
fn labels_regression_set() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/labels");
    let mut dirs: Vec<_> = std::fs::read_dir(&root).expect("tests/labels").filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.is_dir()).collect();
    dirs.sort();
    assert!(!dirs.is_empty());
    let failures: Vec<String> = dirs.iter().filter_map(|d| check(d).err().map(|e| format!("{}: {e}", d.file_name().unwrap_or_default().to_string_lossy()))).collect();
    assert!(failures.is_empty(), "{} of {} cases fail:\n{}", failures.len(), dirs.len(), failures.join("\n"));
}
