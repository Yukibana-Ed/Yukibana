# biber-rs architecture

A port of biber 2.24 (the biblatex backend) to Rust. The goal is a `.bbl`
byte-identical to biber's, the same WARN/ERROR lines and the same exit
status, fast enough to rerun while typing, natively and as
`wasm32-unknown-unknown` next to Papers' incremental pdfTeX.

The code follows biber's own structure: each Rust function names the Perl
sub it ports (`process_labelname`, `_genlabel`, `inherit_from`, …) so a
mismatch can be traced to the Perl source in
`/opt/biber/2026/par-cache/inc/lib/Biber*` line by line.

## Data flow

```
.bcf bytes ──bcf::parse──▶ ControlFile ──Config::apply_bcf──▶ Config, DataModel, Sections, DataLists
                                                                     │
FileSource (fs, or a map of files in wasm) ──input::parse_bib (btparse)──▶ ParsedBib (cached by Session)
                                                                     │
Biber::prepare, per section:                                         ▼
  fetch_data → process_citekey_aliases → instantiate_dynamic (sets, related clones)
  → resolve_alias_refs → resolve_xdata → cite_setmembers → preprocess_sets
  → calculate_interentry → process_interentry (crossref) → validate_datamodel
  → postprocess_sets → process_entries_static (labelname/date/title, presort)
  → process_lists (namedis, uniqueness loop, visible names, hashes, labelalpha,
    extra*, filters, sortinfo, sort) → create_output_section
                                                                     │
bbl::bbl_text ──run::encode_output (NFC, output encoding, perlqq)──▶ RunOutput { bbl, blg, exit }
```

`run::run` is the whole pipeline; `bin/biber-rs.rs` is biber's command line
over it; `session::Session` keeps parsed `.bib` files between runs (keyed
by content hash and the options the parse reads), and `ffi` exposes a
session through a small C ABI for wasm (`biber_set_file`, `biber_remove_file`,
`biber_set_option`, `biber_run`, `biber_bbl`, `biber_output_file`, `biber_blg`).
`RunOutput::output` says what a run does to the .bbl file: rewrites it
(empty after a fatal error), keeps it (biber stopped before opening it:
an unknown encoding, a bad config file) or deletes it (a malformed .bcf:
biber's `... is malformed, last biblatex run probably failed. Deleted
main.bbl`, exit 2). The CLI, the TS `BiberRun.output` and tex-engine
(no .bbl for the next pass, even one the project brings) follow it.

`ts/` is the npm package `@yukibana/papers-biber`: `Biber` keeps one Session
over the wasm module; `controlFacts` reads a .bcf's biblatex version and data
sources; `controlKey` is the .bcf with what biber ignores dropped (repeated
plain citekeys in a section; nocite taken off a key that a later \cite cites;
`*`, set members and order numbers kept), so Papers' tex-engine
(`packages/tex-engine/src/latex.ts`, `#biblatex`) reruns biber between
incremental passes only when that key or a data source changed. tex-engine
gives biber the option `texlive_year`: `LatexSettings.texliveYear`, else
the year of the installation's own `biblatex.sty` (`\abx@version`), else
that of the biblatex that wrote the .bcf; every year 2020-2026 is in
`BIBER_YEARS`, so only an unknown year falls back to busytex.

## Module map and owner areas

Each area lists the modules a worker owns and the dev cases that currently
fail in it (see `/mnt/project-files/biber-rewrite/status.md` for the live
list).

| Area | Modules | What it covers |
|---|---|---|
| **control** | `bcf.rs`, `config.rs`, `conffile.rs`, `tool.rs`, `version.rs`, `run.rs`, `bin/biber-rs.rs` | .bcf parsing, option scopes, biber's full command line, config files (`--configfile`, `biber.conf`, the bundled `biber-tool.conf`), tool mode, version table |
| **datamodel** | `datamodel.rs`, `validate.rs`, `isbn.rs` | data model, constraints and `--validate-datamodel`, Business::ISBN/ISSN/ISMN (ranges in `data/isbn-ranges.txt`, from `scripts/gen-isbn-data.py`) |
| **input-bibtex** | `btparse/`, `input.rs`, `recode.rs`, `encoding.rs` | libbtparse port, macros, source maps, field handlers, names (`parsename`, `parsename_x`), dates (`dates.rs`), LaTeX decoding, input encodings |
| **input-biblatexml** | `input_bltxml.rs`, `bltxml_dom.rs` | `.bltxml` data sources; source maps run on a small mutable tree with the XPath subset they use |
| **sections** | `biber.rs`, `section.rs` | sections, citekeys, aliases, dependents, sets, dynamic sets |
| **crossref/xdata/related** | `inherit.rs` | `calculate_interentry`, `inherit_from`, `resolve_xdata`, `relclone`, `merge_entry_options` |
| **names/uniqueness** | `process.rs` (namedis, uniquename, uniquelist, visible names, hashes) | `un=`, `ul=`, name hashes, `uniqueprimaryauthor`, `uniquework` |
| **labels** | `labelalpha.rs`, `process.rs` (extra* fields) | `_genlabel`, label templates, v/l disambiguation caches, `extraalpha`, `extradate`, `extraname`, `extratitle` |
| **sorting** | `sort.rs`, `collate/`, `locales.rs` | sort templates, `_namestring`/`_liststring`, Unicode::Collate port with locale tailorings, sortinit; `translit.rs` (Lingua::Translit tables); `gcstring.rs` (Unicode::GCString clusters, sombok/Unicode 8) |
| **output** | `bbl.rs`, `recode.rs` (encode), `out_bibtex.rs`, `out_bltxml.rs`, `out_dot.rs` | `.bbl` writer, `output_safechars`, `--output-format=bibtex/biblatexml/dot` (XML::Writer's layout; DOT behind the `dot` feature in wasm) |
| **incremental/perf/wasm** | `session.rs`, `ffi.rs`, `fxhash.rs`, `regex.rs` | caching more than the parse, wasm size and speed; `ts/` and Papers' integration (tex-engine, apps/content, cli) |

Cross-area changes are fine; keep each commit to one area where possible
and rerun the whole comparison before pushing.

## Running the comparison

```
scripts/dev-compare.sh [case-regex]     # builds, then biber's tests and the generated documents
KEEP=1 /home/user/biber-dev/compare.sh "$PWD/target/release/biber-rs" '^labelalpha'   # keep outputs to diff
SET=gen YEAR=2023 /home/user/biber-dev/compare.sh "$PWD/target/release/biber-rs"      # another year's oracle
BIBER_RS_SORTDEBUG=1 target/release/biber-rs main.bcf    # print each entry's sort object (compare with biber --debug)
BIBER_RS_TIMING=1 target/release/biber-rs main.bcf       # per-phase times
```

The candidate command must be an absolute path (the harness runs it in a
scratch copy of each case). Expected outputs are biber 2.24's own
(`/home/user/biber-dev/expected`); WARN/ERROR lines are compared as a
sorted multiset. Never read `/root/biber-hidden/`: it is the held-out set.

Other checks:

```
cargo test --profile test-opt                                # unit tests (collation against Perl, recode, dates)
                                                       # + tests/labels/: .bcf/.bib with biber 2.24's .bbl and warnings
                                                       #   (labels, uniqueness, CJK collation, translit)
                                                       # + tests/control/: broken .bcf files (edits of base.bcf), .bbl deleted or not
cargo run --release --example session_bench -- DIR 5   # cold vs warm Session; asserts warm == cold
cargo build --release --lib --target wasm32-unknown-unknown
node scripts/wasm-smoke.mjs target/wasm32-unknown-unknown/release/biber.wasm DIR EXPECTED.bbl
/home/user/biber-dev/perf/time.sh "$PWD/target/release/biber-rs" 5
```

## Versions

TeX Live years pair biber and biblatex as: 2020 2.16/3.16 (bcf 3.7), 2021
2.17/3.17 (3.8), 2022 and 2023 2.19/3.19 (3.10), 2024 2.20/3.20 (3.11), 2025
2.21/3.21 (3.11), 2026 2.24/3.23 (3.11). Every one of these releases is
implemented. `version::BiberVersion` names the release; `version::Behaviour`
is its row of a table, one field per behaviour change found by diffing the
releases' Perl, each documented with what the other releases do. Code asks
`self.version.behaviour().<field>` and never tests years or version numbers;
the rows are written newest first, each older one listing only what changed
(`..V2_19`). LaTeX::Recode's data and rules are a `recode::Recode` value in
the row: older `recode_data.xml` files are patches over 2.24's.

Which release to follow (`BiberVersion::select`):

1. A pinned release wins: `--texlive-year=Y` (2020–2026, what Papers passes
   from the project's TeX Live year), else `--biber-version=V`.
2. Otherwise the .bcf's control file format version: 3.7 → 2.16, 3.8 →
   2.17, 3.9/3.10 → 2.19, anything else (3.11) → 2.24. biblatex's own
   version (`bltxversion`) is not used: format 3.11 is shared by biblatex
   3.20–3.23 and biber 2.20–2.24, so it cannot tell 2024, 2025 and 2026
   apart, and test .bcf files carry misleading values (biber 2.24's own
   tests say 3.21; Papers knows the year anyway).

On a mismatch (a pinned release whose format is not the .bcf's), the run
fails as that biber does: `ERROR - Error: Found biblatex control file
version 3.7, expected version 3.11.` (the same text in every release), exit
2 and an empty .bbl. `tests/years/` (run by `cargo test`) holds one
document per year made by that year's biblatex, its own biber's output, and
the mismatch case; `scripts/years-compare.sh [year…]` runs the harness's
`years` and `gen` sets for each year with the year pinned.

## Known gaps and deliberate differences

* Not ported: remote data sources, data sources other than bibtex and
  biblatexml (ris, endnotexml, zoterordfxml), `--output-format=bblxml`,
  `--output-format=bibtex` line wrapping (`--output-line-length`), the
  generated `.rng` schema and `--validate-bltxml`, `--validate-config`.
* biblatexml input: XPaths in source maps are a subset (child steps, `.`,
  `..`, `*`, `@attr`, `text()`, predicates `[n]`, `[@a='v']`, `[@a]`,
  `[child='v']`); where biber's Perl would die (a bad date, a missing node)
  the port warns or skips instead. `map_entry_clone` is as broken as
  biber's (the clone keeps the original key).
* Papers: incremental builds use this biber for .bcf files of TeX Live
  2020-2026 with local bibtex data sources (no globs); remote or
  biblatexml sources fall back to busytex. The browser's TeX Live is one
  snapshot, so its year is that snapshot's biblatex's.
* Regex: user patterns (source maps, `no*` options, separators) run on
  fancy-regex after a syntax translation (`regex.rs`). Not supported:
  recursion, code blocks, `\G`, `\K`, branch reset `(?|…)`, case-insensitive
  backreferences and multi-character case folds under `/i` (`ß` ~ `SS`), and
  Perl's retry of a non-empty match where an empty one just matched. POSIX
  classes, `\N`, `\g`/`\k` backreferences, octal/`\c`/`\o{}` escapes and
  `(?^…)` are translated. Flags follow biber exactly: source
  map matches are `qr//` (only `/i`), `noinit`/`nolabel`/`nosort`/
  `nonamestring` take `/xms`, `nolabelwidthcount` none.
* Source map replacements are evaluated as Perl double-quoted strings
  (`regex::interpolate_perl_dq`: escapes, case modifiers, match variables,
  undefined variables as empty, compile errors as biber's warning). Not
  reproducible: `$$` (a process id), `@{[ code ]}`, `$.`; the `(eval N)`
  number in that warning's text differs from biber's (the harness and
  `tests/contents` ignore it).
* URIs: `uri::uri_as_string` is URI.pm 5.27's `new()->as_string`
  (IDNA hosts for server schemes, `[`/`]` escaped outside the host);
  `geo:` normalisation is not ported.
* Collation: Unicode::Collate 1.31 with biber's tailorings and the
  `overrideCJK` tables (pinyin, stroke, zhuyin, big5, gb2312, JIS, Korean), checked against
  Perl; `hangul_terminator` and `ignore_level2` are not supported.
* Perl hash order: biber's output depends on hash order in a few places;
  the port picks one fixed order and says so where it does:
  * the order warnings are logged in (the harness compares them sorted);
  * `rawstring` of extended-format names (only compared with "others");
  * `calculate_interentry` promotes crossref/xref parents in key order;
  * `resolve_xdata` walks entries in key order (affects warning order only).
* Older releases (2.16–2.21), modelled: Text::BibTeX 0.x's messages
  name biber's temporary UTF-8 copy of the .bib, written here as
  `/tmp/biber_tmp_XXXX/<md5 of the name>_0.utf8` (biber's directory part and
  process id are random), names and lists are split without a location,
  `@string` values report undefined macros twice, and the decoded buffer
  has the old layout (a second-pass error has its line numbers); the copy
  is NFC before 2.21 and NFD in 2.21 (`slurp_switchw` without `NFC`), and
  Text::BibTeX 0.x counts top-level junk in bytes of the copy and quotes
  its text as the copy's UTF-8 bytes read as Latin-1 (`undefined macro
  "Ã¼nd"` before 2.21, `"uÌ\u{88}nd"` in 2.21; `Behaviour::tmp_copy_nfd`);
  `labeltitle` name lists are compared by reference for extratitle,
  extratitleyear and work uniqueness; greedy range patterns and
  `rangelen`'s zero-digit filling; the old name checks; sections without
  entries get no `\refsection` block. Not modelled: bibtex output of
  non-ASCII `@STRING` macros before 2.19 (Perl wrote the UTF-8 bytes
  undecoded); 2.16 logs each warning as it happens (the port logs them at
  the end, as 2.17+ do); 2.16 counts crossrefs to missing entries towards
  `mincrossrefs`; Text::BibTeX 0.x's parser (a PCCTS grammar: other
  syntax error messages and recovery, `@` inside an entry lexed as a name,
  no "invalid token" warning for control characters;
  `tests/diagnostics/years/gaps.txt`); the order of warnings. Before 2.24 `resolve_xdata`
  walks entries in Perl hash order, and a fatal circular XDATA error stops
  it part way, so which XDATA warnings precede the error changes from run
  to run (biber 2.21 run three times on its `xdata` test logs 13, 13 and 23
  warnings): the harness's `xdata` case for 2021–2025 cannot match.
* Diagnostics (`tests/diagnostics`, checked in order against biber 2.24):
  `btparse/` follows the Text::BibTeX bundled with biber 2.24, which is an
  earlier state of its 1.00 rewrite than the published source: a bare
  `@comment` and an entry with a key but no fields are syntax errors.
  Errors from splitting names and lists join the data source's parse
  errors and are reported after them (so a parse error, which exits,
  hides them). Messages quoting a Perl source location (`... at FILE line
  N.`) use the oracle's path, `/opt/biber/2026/par-cache/inc/lib`; a real
  installation's differs. Lax `utf8` input that Perl accepts but a Rust
  string cannot hold (surrogates, code points beyond U+10FFFF) is read as
  NUL bytes, which btparse replaces as it does the bytes Perl writes.
  The same cases run by each older year's biber are
  `tests/diagnostics/years/<year>` (compared sorted, with `<TMP>` for the
  temporary copy and `<perl-source>` for Perl locations): 163 of 168 match
  per year. Not modelled: UTF-16/UTF-32 input encodings (unknown encoding);
  biber 2.16-2.21 dying on an unknown output encoding (exit 255 or 25); after an error with
  `--nodieonerror`, btparse's recovery is the published source's.
* Control files: biber's well-formedness check is libxml2's;
  roxmltree plus `bcf::libxml_rejects` (vertical tab/form feed, character
  references to surrogates or past U+10FFFF, an XML declaration with a
  version other than 1.x or a bad `standalone`, `<?xml` PIs after the
  start, `xmlns:p=""`) agree with it on the cases in `tests/control`. Not
  modelled: libxml2 accepts U+FFFE/U+FFFF (we reject them), refuses an
  unknown `encoding` name in the declaration (we accept it), and a .bcf
  starting with a BOM makes biber 2.24 die (exit 25) while we read it.
* Logs: `.blg` INFO lines are not biber's (timestamps, paths); only
  WARN/ERROR lines are meant to match.
