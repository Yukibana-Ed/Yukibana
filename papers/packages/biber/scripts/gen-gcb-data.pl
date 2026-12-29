#!/usr/bin/perl
# gen-gcb-data.pl PAR_LIB > data/gcb.txt
# Probes Unicode::GCString (sombok, as bundled with biber) for the grapheme
# cluster class of every code point, printing ranges `START END CLASS` (hex)
# for every class other than Other. Classes: CR LF Control Extend Prepend
# RI L V T LV LVT. Extend covers SpacingMark (they cluster alike).
use strict;
use warnings;
use lib $ARGV[0];
use Unicode::GCString;
sub n { Unicode::GCString->new($_[0])->length }
my ($L, $V, $T, $LV) = ("\x{1100}", "\x{1161}", "\x{11A8}", "\x{AC00}");
my @out;
my ($cur, $start) = ('', 0);
for my $cp (0 .. 0x10FFFF) {
  my $c;
  if ($cp >= 0xD800 && $cp <= 0xDFFF) { $c = 'Other' }
  else {
    my $x = chr($cp);
    if ($cp == 0x0D) { $c = 'CR' }
    elsif ($cp == 0x0A) { $c = 'LF' }
    elsif (n("a$x") == 1) { $c = 'Extend' }
    elsif (n("${x}a") == 1) { $c = 'Prepend' }
    elsif (n("$x\x{301}") == 2) { $c = 'Control' }
    elsif (n("$x$L") == 1) { $c = 'L' }
    elsif (n("$L$x") == 1 && n("$x$V") == 1 && n("$V$x") == 1) { $c = 'V' }
    elsif (n("$L$x") == 1 && n("$x$V") == 1) { $c = 'LV' }
    elsif (n("$L$x") == 1) { $c = 'LVT' }
    elsif (n("$V$x") == 1) { $c = 'T' }
    elsif (n("$x$x") == 1) { $c = 'RI' }
    else { $c = 'Other' }
  }
  if ($c ne $cur) {
    push @out, [$start, $cp - 1, $cur] if $cur ne '' && $cur ne 'Other';
    ($cur, $start) = ($c, $cp);
  }
}
push @out, [$start, 0x10FFFF, $cur] if $cur ne 'Other';
printf "%X %X %s\n", @$_ for @out;
