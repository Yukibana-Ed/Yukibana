#!/bin/bash
# years-compare.sh [year...]: build biber-rs, then compare it with each TeX Live
# year's own biber (default: every year 2020-2025) on that year's biber test
# data (SET=years) and the generated documents made with that year's biblatex
# (SET=gen), pinning the year with --texlive-year as Papers does.
set -u
here=$(cd "$(dirname "$0")/.." && pwd)
cargo build --release -j2 --manifest-path "$here/Cargo.toml" >&2 || exit 2
years=${*:-2025 2024 2023 2022 2021 2020}
for y in $years; do
  for set in years gen; do
    r=$(SET=$set YEAR=$y JOBS=${JOBS:-3} /home/user/biber-dev/compare.sh "$here/target/release/biber-rs --texlive-year=$y" "${RE:-.}" < /dev/null)
    [ "${VERBOSE:-0}" = 1 ] && printf '%s\n' "$r" | grep -v '^PASS'
    echo "$y $set: $(printf '%s\n' "$r" | tail -n 1)"
  done
done
