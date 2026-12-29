#!/bin/bash
# make-expected-years.sh [year...]: the diagnostics set for the older TeX Live years
# (default 2020 2021 2022 2024 2025; 2023 has 2022's biber). For each year, bcf/<mode>.tex
# is made into years/<year>/bcf/<mode>.bcf by that year's biblatex (/opt/biber/make-bcf),
# and that year's biber (/opt/biber/<year>/run-biber) writes years/<year>/expected/<case>.*
# as make-expected.sh does, except that .warn is sorted and the temporary UTF-8 copy that
# biber before 2.24 names in BibTeX messages (<TMPDIR>/biber_tmp_XXXX/<hex>_<pid>.utf8)
# is written <TMP>, and a Perl source location " at <perl-source>". A case whose biber dies by a signal (exit > 128) or hangs (timeout, 124) is left out.
set -u
here=$(cd "$(dirname "$0")" && pwd)
if [ "${1:-}" = --case ]; then
  y=$2; c=$3; d="$here/years/$y"
  mode=$(cat "$here/cases/$c.mode" 2>/dev/null || echo all)
  opts=(); [ -f "$here/cases/$c.opts" ] && mapfile -t opts < "$here/cases/$c.opts"
  w=$(mktemp -d /tmp/biber-diagy.XXXXXX)
  cp "$d/bcf/$mode.bcf" "$w/main.bcf"; cp "$here/cases/$c.bib" "$w/test.bib"
  (cd "$w" && timeout 60 /opt/biber/$y/run-biber "${opts[@]}" main.bcf > /dev/null 2>&1; echo $? > exit)
  rm -f "$d/expected/$c".*
  st=$(cat "$w/exit"); if [ "$st" -le 128 ] && [ "$st" != 124 ]; then
    cp "$w/exit" "$d/expected/$c.exit"
    [ -f "$w/main.bbl" ] && cp "$w/main.bbl" "$d/expected/$c.bbl"
    sed -n -E 's/^\[[0-9]+\] [A-Za-z0-9_:.]+:[0-9]+> ((WARN|ERROR) - .*)$/\1/p' "$w/main.blg" \
      | sed -E 's#[^ ]*biber_tmp_[^/ ]+/[0-9a-f]+_[0-9]+\.utf8#<TMP>#g; s# at /[^ ]*/inc/lib/[^ ]+ line [0-9]+\.?# at <perl-source>#g' | LC_ALL=C sort > "$d/expected/$c.warn"
  fi
  rm -rf "$w"; exit 0
fi
years=${*:-2020 2021 2022 2024 2025}
for y in $years; do
  d="$here/years/$y"; mkdir -p "$d/bcf" "$d/expected"
  for t in "$here"/bcf/*.tex; do
    m=$(basename "$t" .tex)
    W=$(mktemp -d /tmp/biber-diagy.XXXXXX); cp "$t" "$W/$m.tex"
    /opt/biber/make-bcf "$y" "$W" "$m.tex" >/dev/null 2>&1
    cp "$W/$m.bcf" "$d/bcf/$m.bcf"; rm -rf "$W"
  done
  cases=$(cd "$here/cases" && ls *.bib | sed 's/\.bib$//')
  printf '%s\n' $cases | xargs -P"${JOBS:-2}" -I{} "$here/make-expected-years.sh" --case "$y" {}
  echo "made $y"
done
