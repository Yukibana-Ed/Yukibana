#!/bin/bash
# make-expected.sh [biber-command] [case...]: run biber 2.24 (the oracle) on each control-file case and write
# expected/<case>.{warn,exit} and expected/<case>.bbl (what main.bbl holds afterwards; none: biber deleted it).
# A case is ../diagnostics/bcf/all.bcf changed by cases/<case>.edit (see edit() below and `apply_edit` in ../control.rs, which must
# agree), run as main.bcf next to test.bib and a stale main.bbl.
set -u
here=$(cd "$(dirname "$0")" && pwd)
BIBER=${1:-/opt/biber/2026/run-biber}; shift 2>/dev/null
cases=${*:-$(cd "$here/cases" && ls *.edit | sed 's/\.edit$//')}
edit() { # edit <spec> <base> <out>: first line the operation, the rest its arguments, with \n \t \\ \u{HEX} escapes
  python3 -I - "$1" "$2" "$3" <<'PY'
import re, sys
spec, base, out = sys.argv[1:]
lines = open(spec, encoding='utf-8').read().split('\n')
if lines and lines[-1] == '': lines.pop()
unesc = lambda s: re.sub(r'\\(n|t|\\|u\{([0-9a-fA-F]+)\})', lambda m: {'n': '\n', 't': '\t', '\\': '\\'}.get(m.group(1)) or chr(int(m.group(2), 16)), s)
data = open(base, 'rb').read()
op, *args = lines[0].split(' ', 1) + lines[1:]
if op == 'truncate': data = data[:int(args[0])]
elif op == 'whole': data = unesc(args[0] if args else '').encode('utf-8', 'surrogatepass')
elif op == 'append': data += unesc(args[0]).encode('utf-8', 'surrogatepass')
elif op == 'replace':
    f, t = (unesc(a).encode('utf-8', 'surrogatepass') for a in args[:2])
    assert f in data, spec
    data = data.replace(f, t, 1)
else: sys.exit(f'unknown edit {op}')
open(out, 'wb').write(data)
PY
}
for c in $cases; do
  w=$(mktemp -d /tmp/biber-control.XXXXXX)
  edit "$here/cases/$c.edit" "$here/../diagnostics/bcf/all.bcf" "$w/main.bcf" || exit 1
  cp "$here/test.bib" "$w/test.bib"; printf 'stale\n' > "$w/main.bbl"
  (cd "$w" && "$BIBER" main.bcf > /dev/null 2>&1; echo $? > exit)
  cp "$w/exit" "$here/expected/$c.exit"
  rm -f "$here/expected/$c.bbl"; [ -f "$w/main.bbl" ] && cp "$w/main.bbl" "$here/expected/$c.bbl"
  sed -n -E 's/^\[[0-9]+\] [A-Za-z0-9_:.]+:[0-9]+> ((WARN|ERROR) - .*)$/\1/p' "$w/main.blg" > "$here/expected/$c.warn"
  rm -rf "$w"
done
