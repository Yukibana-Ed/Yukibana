//! `cargo run --release --example session_bench -- <dir> [runs]`: time a
//! cold run and warm `Session` runs on `<dir>/main.bcf`, and check that the
//! warm .bbl equals the cold one byte for byte.

use std::time::Instant;

use biber::{FileSource, RunInput, Session};

struct Dir(String);

impl FileSource for Dir {
    fn read(&self, name: &str) -> Option<Vec<u8>> {
        let p = if name.starts_with('/') { name.to_string() } else { format!("{}/{}", self.0, name) };
        std::fs::read(p).ok()
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let dir = args.get(1).cloned().unwrap_or_else(|| ".".into());
    let runs: usize = args.get(2).and_then(|n| n.parse().ok()).unwrap_or(5);
    let bcf = std::fs::read(format!("{dir}/main.bcf")).expect("main.bcf");
    let fs = Dir(dir.clone());
    let input = RunInput { bcf_name: "main.bcf", bcf: &bcf, options: &[] };
    let t = Instant::now();
    let cold = biber::run(&input, &fs, None);
    println!("cold      {:>8.1} ms", t.elapsed().as_secs_f64() * 1000.0);
    let mut s = Session::new();
    let t = Instant::now();
    let first = s.run(&input, &fs);
    println!("session 1 {:>8.1} ms", t.elapsed().as_secs_f64() * 1000.0);
    assert_eq!(first.bbl, cold.bbl, "first session run differs from cold run");
    let mut ts = Vec::new();
    for _ in 0..runs {
        let t = Instant::now();
        let warm = s.run(&input, &fs);
        ts.push(t.elapsed().as_secs_f64() * 1000.0);
        assert_eq!(warm.bbl, cold.bbl, "warm session run differs from cold run");
    }
    ts.sort_by(f64::total_cmp);
    println!("warm      {:>8.1} ms median of {} (min {:.1})", ts[ts.len() / 2], runs, ts[0]);
}
