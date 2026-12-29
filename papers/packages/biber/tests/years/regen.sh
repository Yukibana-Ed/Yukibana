#!/bin/bash
# regen.sh [year...]: remake each year's .bcf from main.tex with that TeX Live
# year's biblatex (/opt/biber/make-bcf) and its expected results with that
# year's biber (/opt/biber/<year>/run-biber); and the mismatch case: the 2020
# .bcf given to TeX Live 2025's biber.
set -u
here=$(cd "$(dirname "$0")" && pwd)
years=${*:-2020 2021 2022 2023 2024 2025}
warns() {
  sed -n -E 's/^(\[[0-9]+\] [A-Za-z0-9_:.]+:[0-9]+> )?((WARN|ERROR) - .*)$/\2/p' "$1" | sort
}
for y in $years; do
  d="$here/$y"; mkdir -p "$d"
  W=$(mktemp -d); cp "$here/main.tex" "$here/refs.bib" "$W/"
  /opt/biber/make-bcf "$y" "$W" main.tex >/dev/null 2>&1
  [ -f "$W/main.bcf" ] || { echo "no bcf for $y" >&2; rm -rf "$W"; continue; }
  cp "$W/main.bcf" "$d/main.bcf"
  (cd "$W" && /opt/biber/$y/run-biber main >/dev/null 2>&1)
  cp "$W/main.bbl" "$d/expected.bbl"; warns "$W/main.blg" > "$d/expected.warn"
  rm -rf "$W"; echo "made $y"
done
d="$here/mismatch"; mkdir -p "$d"
W=$(mktemp -d); cp "$here/2020/main.bcf" "$here/refs.bib" "$W/"
(cd "$W" && /opt/biber/2025/run-biber main >/dev/null 2>&1; echo $? > exit)
cp "$W/main.bbl" "$d/expected.bbl"; cp "$W/exit" "$d/expected.exit"; warns "$W/main.blg" > "$d/expected.warn"
rm -rf "$W"; echo "made mismatch (exit $(cat "$d/expected.exit"))"
# The cases in cases/<case>/ (main.tex, refs.bib): each year's .bcf and its biber's
# results in cases/<case>/<year>/; warnings sorted, the temporary UTF-8 copy biber before
# 2.24 names in BibTeX messages written <TMP>, and expected.exit beside them.
for c in "$here"/cases/*/; do
  c=${c%/}
  for y in $years; do
    d="$c/$y"; mkdir -p "$d"
    W=$(mktemp -d); cp "$c/main.tex" "$c/refs.bib" "$W/"
    /opt/biber/make-bcf "$y" "$W" main.tex >/dev/null 2>&1
    [ -f "$W/main.bcf" ] || { echo "no bcf for $c $y" >&2; rm -rf "$W"; continue; }
    cp "$W/main.bcf" "$d/main.bcf"
    (cd "$W" && /opt/biber/$y/run-biber main >/dev/null 2>&1; echo $? > exit)
    cp "$W/main.bbl" "$d/expected.bbl"; cp "$W/exit" "$d/expected.exit"
    warns "$W/main.blg" | sed -E 's#[^ ]*biber_tmp_[^/ ]+/[0-9a-f]+_[0-9]+\.utf8#<TMP>#g' | sort > "$d/expected.warn"
    rm -rf "$W"; echo "made $(basename "$c") $y"
  done
done
