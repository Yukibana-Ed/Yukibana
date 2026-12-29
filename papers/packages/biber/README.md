# biber-rs

A Rust port of biber 2.24, the biblatex backend, for Yukibana Papers: the
same `.bbl` as biber, natively and in WebAssembly. See `ARCHITECTURE.md`.

```
cargo build --release                       # target/release/biber-rs
target/release/biber-rs [options] main.bcf  # biber's command line; writes main.bbl and main.blg
cargo test --profile test-opt
cargo build --release --lib --target wasm32-unknown-unknown   # target/wasm32-unknown-unknown/release/biber.wasm
scripts/dev-compare.sh [case-regex]         # compare with biber 2.24 on the dev cases
```

## Library

* `biber::run(&RunInput, &dyn FileSource, None) -> RunOutput`: one run from
  the .bcf bytes, options and readable files to `.bbl`/`.blg` bytes and an
  exit status.
* `biber::Session`: the same, keeping parsed `.bib` files between runs. A
  warm run's output is byte-identical to a cold run's.

## C ABI (wasm)

`biber_session_new`, `biber_set_file(s, name, len, data, len)`,
`biber_set_option(s, name, len, value, len)`, `biber_run(s, bcf, len) ->
exit`, `biber_bbl(s, &len)`, `biber_blg(s, &len)`, `biber_session_free`,
with `biber_alloc`/`biber_free` for buffers. `scripts/wasm-smoke.mjs` shows
the calls from JavaScript.
