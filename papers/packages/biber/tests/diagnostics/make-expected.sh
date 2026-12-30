#!/bin/bash
# make-expected.sh [biber-command] [case...]: run biber 2.24 (the oracle) on each case and
# write expected/<case>.{warn,exit,bbl}. A case is cases/<case>.bib, run as test.bib by
# bcf/<mode>.bcf (mode from cases/<case>.mode, default "all"), with the command-line
# options in cases/<case>.opts (one "--name=value" per line). .warn holds the .blg's
# WARN/ERROR lines in order, without the "[ms] File.pm:NN> " prefix; no .bbl means
# biber wrote none. The .bcf files come from bcf/<mode>.tex via /opt/biber/make-bcf 2026.
set -u
here=$(cd "$(dirname "$0")" && pwd)
BIBER=${1:-/opt/biber/2026/run-biber}; shift 2>/dev/null
cases=${*:-$(cd "$here/cases" && ls *.bib | sed 's/\.bib$//')}
for c in $cases; do
  mode=$(cat "$here/cases/$c.mode" 2>/dev/null || echo all)
  opts=(); [ -f "$here/cases/$c.opts" ] && mapfile -t opts < "$here/cases/$c.opts"
  w=$(mktemp -d /tmp/biber-diag.XXXXXX)
  cp "$here/bcf/$mode.bcf" "$w/main.bcf"; cp "$here/cases/$c.bib" "$w/test.bib"
  (cd "$w" && "$BIBER" "${opts[@]}" main.bcf > /dev/null 2>&1; echo $? > exit)
  cp "$w/exit" "$here/expected/$c.exit"
  rm -f "$here/expected/$c.bbl"; [ -f "$w/main.bbl" ] && cp "$w/main.bbl" "$here/expected/$c.bbl"
  sed -n -E 's/^\[[0-9]+\] [A-Za-z0-9_:.]+:[0-9]+> ((WARN|ERROR) - .*)$/\1/p' "$w/main.blg" > "$here/expected/$c.warn"
  rm -rf "$w"
done
