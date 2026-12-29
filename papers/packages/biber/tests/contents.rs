//! Field-contents regression set: each directory under `tests/contents/`
//! holds a `.bcf` (made by biblatex 3.23 from its `main.tex`), its data
//! files and biber 2.24's results (`expected.bbl`, `expected.warn`: the
//! sorted WARN/ERROR lines, `expected.exit`). `regen.sh` remakes them.
//!
//! Each case must give the same .bbl bytes, the same multiset of warnings
//! and the same exit status.

use std::path::{Path, PathBuf};

use biber::{FileSource, RunInput, run};

struct Dir(PathBuf);

impl FileSource for Dir {
    fn read(&self, name: &str) -> Option<Vec<u8>> {
        std::fs::read(self.0.join(name)).ok()
    }
}

/// WARN/ERROR lines without biber's `[ms] File.pm:NN> ` prefix, with Perl
/// source locations and string-eval numbers made generic, sorted.
fn warnings(blg: &str) -> Vec<String> {
    let mut v: Vec<String> = blg
        .lines()
        .filter_map(|l| {
            let p = l.find("WARN - ").or_else(|| l.find("ERROR - "))?;
            let mut m = l[p..].to_string();
            if let Some(a) = m.find(" at /") {
                if let Some(e) = m[a..].find(" line ") {
                    let rest = &m[a + e + 6..];
                    let n = rest.chars().take_while(|c| c.is_ascii_digit()).count();
                    let tail = rest[n..].strip_prefix('.').unwrap_or(&rest[n..]).to_string();
                    m = format!("{} at <perl-source>{}", &m[..a], tail);
                }
            }
            while let Some(a) = m.find("(eval ").filter(|a| m[a + 6..].starts_with(|c: char| c.is_ascii_digit())) {
                let n = m[a + 6..].chars().take_while(|c| c.is_ascii_digit()).count();
                m = format!("{}(eval N{}", &m[..a], &m[a + 6 + n..]);
            }
            Some(m)
        })
        .collect();
    v.sort();
    v
}

fn run_case(dir: &Path) -> Result<(), String> {
    let bcf = std::fs::read(dir.join("main.bcf")).map_err(|e| e.to_string())?;
    let out = run(&RunInput { bcf_name: "main.bcf", bcf: &bcf, options: &[] }, &Dir(dir.to_path_buf()), None);
    let mut why = Vec::new();
    let exp_bbl = std::fs::read(dir.join("expected.bbl")).unwrap_or_default();
    if out.bbl != exp_bbl {
        let (a, b) = (String::from_utf8_lossy(&exp_bbl), String::from_utf8_lossy(&out.bbl));
        let first = a.lines().zip(b.lines()).position(|(x, y)| x != y).unwrap_or(a.lines().count().min(b.lines().count()));
        why.push(format!("bbl differs at line {}: expected {:?}, got {:?}", first + 1, a.lines().nth(first), b.lines().nth(first)));
    }
    let exp_warn: Vec<String> = std::fs::read_to_string(dir.join("expected.warn")).unwrap_or_default().lines().map(str::to_string).collect();
    let got_warn = warnings(&out.blg);
    if exp_warn != got_warn {
        let missing: Vec<&String> = exp_warn.iter().filter(|w| !got_warn.contains(w)).collect();
        let extra: Vec<&String> = got_warn.iter().filter(|w| !exp_warn.contains(w)).collect();
        why.push(format!("warnings differ: missing {:?}, extra {:?}", missing, extra));
    }
    let exp_exit: i32 = std::fs::read_to_string(dir.join("expected.exit")).unwrap_or_default().trim().parse().unwrap_or(0);
    if exp_exit != out.exit as i32 {
        why.push(format!("exit {} expected, got {}", exp_exit, out.exit));
    }
    if why.is_empty() { Ok(()) } else { Err(why.join("; ")) }
}

#[test]
fn contents_regression_set() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/contents");
    let mut cases: Vec<PathBuf> = std::fs::read_dir(&root).expect("tests/contents").filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.join("main.bcf").is_file()).collect();
    cases.sort();
    assert!(!cases.is_empty());
    let failures: Vec<String> = cases.iter().filter_map(|c| run_case(c).err().map(|e| format!("{}: {}", c.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(), e))).collect();
    assert!(failures.is_empty(), "{} of {} cases fail:\n{}", failures.len(), cases.len(), failures.join("\n"));
}
