#!/bin/bash
# regen.sh [case...]: remake each case's .bcf from its main.tex with TeX Live
# 2026's biblatex (/opt/biber/make-bcf) and its expected results with biber
# 2.24 (/opt/biber/2026/run-biber). ENGINE=xelatex|lualatex (or a case's ENGINE file) to switch engine.
set -u
here=$(cd "$(dirname "$0")" && pwd)
cd "$here" || exit 2
cases=${*:-$(ls -d */ | tr -d /)}
for c in $cases; do
  d="$here/$c"
  eng=${ENGINE:-$(cat "$d/ENGINE" 2>/dev/null || echo pdflatex)}
  ENGINE=$eng /opt/biber/make-bcf 2026 "$d" main.tex >/dev/null 2>&1
  rm -f "$d"/main.aux "$d"/main.log "$d"/main.run.xml "$d"/main.make-bcf.log
  [ -f "$d/main.bcf" ] || { echo "no bcf for $c" >&2; continue; }
  S=$(mktemp -d); cp "$d"/main.bcf "$d"/*.bib "$S"/
  (cd "$S" && /opt/biber/2026/run-biber main >/dev/null 2>&1; echo $? > exit)
  cp "$S/main.bbl" "$d/expected.bbl" 2>/dev/null || : > "$d/expected.bbl"
  cp "$S/exit" "$d/expected.exit"
  sed -n -E 's/^(\[[0-9]+\] [A-Za-z0-9_:.]+:[0-9]+> )?((WARN|ERROR) - .*)$/\2/p' "$S/main.blg" \
    | sed -E 's# at /[^ ]*/inc/lib/[^ ]+ line [0-9]+\.?# at <perl-source>#g; s/\(eval [0-9]+\)/(eval N)/g' | sort > "$d/expected.warn"
  rm -rf "$S"; echo "made $c (exit $(cat "$d/expected.exit"))"
done
