#!/usr/bin/perl
# gen-translit-data.pl PAR_LIB > data/translit.tsv
# Dumps the Lingua::Translit tables biber uses (Biber::Utils::_get_transliterator)
# as `table TAB from TAB to TAB before TAB after`, rules in order; an empty
# before/after means no context.
use strict;
use warnings;
use lib $ARGV[0];
use Lingua::Translit::Tables;
binmode STDOUT, ':utf8';
for my $n ('iast_devanagari', 'ala-lc_rus', 'bgn/pcgn_rus_standard') {
  my $t = $Lingua::Translit::Tables::tables{$n} or die "no table $n";
  for my $r (@{$t->{rules}}) {
    my $c = $r->{context} // {};
    print join("\t", $n, $r->{from}, $r->{to}, $c->{before} // '', $c->{after} // ''), "\n";
  }
}
