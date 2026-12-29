#!/usr/bin/env python3
"""gen-isbn-data.py RangeMessage.xml > data/isbn-ranges.txt

Business::ISBN::Data's _parse_range_message, as one line per registration
group: "<978|979> <group> <low> <high> <low> <high> ...".
"""
import re, sys
data = open(sys.argv[1], encoding='utf-8').read()
groups = re.search(r'<RegistrationGroups>(.*?)</RegistrationGroups>', data, re.S).group(1)
for g in re.findall(r'<Group>(.*?)</Group>', groups, re.S):
    m = re.search(r'<Prefix>(97[89]-)?([0-9]+?)</Prefix>', g)
    ip = '979' if m.group(1) == '979-' else '978'
    rules = []
    for r in re.findall(r'<Rule>(.*?)</Rule>', g, re.S):
        if '<Length>0</Length>' in r:
            continue
        rng = re.search(r'<Range>(.*?)</Range>', r).group(1)
        ln = int(re.search(r'<Length>(.*?)</Length>', r).group(1))
        lo, hi = rng.split('-', 1)
        rules += [lo[:ln], hi[:ln]]
    print(' '.join([ip, m.group(2)] + rules))
