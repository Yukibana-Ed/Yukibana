#!/usr/bin/env python3
"""Generate data/ducet.bin and data/collate-locales.txt from Unicode::Collate 1.31.

Usage: python3 -I scripts/gen-collate-data.py <Unicode/Collate dir> <out data dir>

ducet.bin: little-endian records, one per allkeys.txt line:
  u8 ncp, ncp x u32 code point, u8 nce, nce x (u8 variable, u16 w1, u16 w2, u16 w3, u16 w4)
collate-locales.txt: per locale "@locale <name>", option lines "@<key> <value>",
  then the tailoring entry lines, then "@end".
cjk/<Module>.txt: the __DATA__ of Unicode::Collate::CJK::<Module> (overrideCJK tables).
"""
import os, re, struct, sys

src, out = sys.argv[1], sys.argv[2]
recs = bytearray()
n = 0
with open(os.path.join(src, 'allkeys.txt'), encoding='ascii') as f:
    for line in f:
        if line.startswith('#') or line.startswith('@') or not re.match(r'\s*[0-9A-Fa-f]', line):
            continue
        line = re.sub(r'[#%].*', '', line)
        e, k = line.split(';', 1)
        cps = [int(x, 16) for x in e.split()]
        ces = []
        for arr in re.findall(r'\[([^\[\]]+)\]', k):
            var = 1 if '*' in arr else 0
            wt = [int(x, 16) for x in re.findall(r'[0-9A-Fa-f]+', arr)]
            wt = (wt + [0, 0, 0, 0])[:4]
            ces.append((var, wt))
        recs += struct.pack('<B', len(cps)) + b''.join(struct.pack('<I', c) for c in cps)
        recs += struct.pack('<B', len(ces))
        for var, wt in ces:
            recs += struct.pack('<BHHHH', var, *wt)
        n += 1
with open(os.path.join(out, 'ducet.bin'), 'wb') as f:
    f.write(struct.pack('<I', n) + recs)

lines = []
ldir = os.path.join(src, 'Locale')
for fn in sorted(os.listdir(ldir)):
    if not fn.endswith('.pl'):
        continue
    t = open(os.path.join(ldir, fn), encoding='utf-8').read()
    lines.append('@locale ' + fn[:-3])
    for key in ('backwards', 'upper_before_lower', 'variable', 'alternate'):
        m = re.search(r'^\s*%s\s*=>\s*\'?([\w-]+)\'?' % key, t, re.M)
        if m:
            lines.append('@%s %s' % (key, m.group(1)))
    m = re.search(r'^\s*suppress\s*=>\s*\[([^\]]*)\]', t, re.M)
    if m:
        lines.append('@suppress ' + ' '.join('%X' % int(x, 0) for x in re.findall(r'0x[0-9A-Fa-f]+', m.group(1))))
    m = re.search(r'overrideCJK\s*=>\s*\\&Unicode::Collate::CJK::(\w+)::', t)
    if m:
        lines.append('@overrideCJK ' + m.group(1))
    m = re.search(r"entry\s*=>\s*<<'ENTRY'[^\n]*\n(.*?)\nENTRY\n", t, re.S)
    if m:
        for l in m.group(1).split('\n'):
            l = re.sub(r'\s*#.*', '', l)
            if l.strip():
                lines.append(l)
    lines.append('@end')
with open(os.path.join(out, 'collate-locales.txt'), 'w', encoding='utf-8') as f:
    f.write('\n'.join(lines) + '\n')
os.makedirs(os.path.join(out, 'cjk'), exist_ok=True)
for fn in sorted(os.listdir(os.path.join(src, 'CJK'))):
    t = open(os.path.join(src, 'CJK', fn), encoding='utf-8').read()
    data = t.split('\n__DATA__\n', 1)[1].split('\n__END__\n', 1)[0]
    with open(os.path.join(out, 'cjk', fn[:-3] + '.txt'), 'w', encoding='utf-8') as f:
        f.write(data.rstrip('\n') + '\n')
print(n, 'ducet records')
