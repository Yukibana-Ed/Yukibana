//! Which biber release to behave like. Papers supports TeX Live 2020 to
//! 2026, whose biber/biblatex pairs are:
//!
//! | TL   | biber | biblatex | .bcf |
//! |------|-------|----------|------|
//! | 2020 | 2.16  | 3.16     | 3.7  |
//! | 2021 | 2.17  | 3.17     | 3.8  |
//! | 2022 | 2.19  | 3.19     | 3.10 |
//! | 2023 | 2.19  | 3.19     | 3.10 |
//! | 2024 | 2.20  | 3.20     | 3.11 |
//! | 2025 | 2.21  | 3.21     | 3.11 |
//! | 2026 | 2.24  | 3.23     | 3.11 |
//!
//! Every behaviour difference between releases is a field of
//! [`Behaviour`], one row per release ([`BiberVersion::behaviour`]), so
//! callers never compare versions themselves. How a run picks its release
//! is [`BiberVersion::select`].

/// A biber release.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum BiberVersion {
    V2_16,
    V2_17,
    V2_19,
    V2_20,
    V2_21,
    V2_24,
}

impl BiberVersion {
    /// The release to behave like when nothing pins one: the newest
    /// release that accepts the .bcf's format version (`version`
    /// attribute): 3.7 → 2.16, 3.8 → 2.17, 3.9 and 3.10 → 2.19, anything
    /// else → 2.24.
    ///
    /// The biblatex version (`bltxversion`) is deliberately not used: .bcf
    /// 3.11 is written by biblatex 3.20 to 3.23 and accepted by every biber
    /// from 2.20 to 2.24 (biber 2.24's own test files say 3.21, TL 2025's
    /// say 3.20), so only the TeX Live year a project pins can tell 2.20,
    /// 2.21 and 2.24 apart. See [`BiberVersion::select`].
    pub fn from_bcf(bcf_version: &str, _bltx_version: &str) -> BiberVersion {
        match bcf_version {
            "3.7" => BiberVersion::V2_16,
            "3.8" => BiberVersion::V2_17,
            "3.9" | "3.10" => BiberVersion::V2_19,
            _ => BiberVersion::V2_24,
        }
    }

    /// The release a run behaves like: the pinned one (a TeX Live year,
    /// `--texlive-year`, or a release, `--biber-version`; the year wins if
    /// both are given) or else [`BiberVersion::from_bcf`].
    ///
    /// A pinned release does not adapt to the .bcf: as the real biber of
    /// that year, it refuses a .bcf of another format version with "Found
    /// biblatex control file version X, expected version Y" (exit 2, empty
    /// .bbl). That is what the project would get from its TeX Live.
    pub fn select(pinned: Option<BiberVersion>, bcf_version: &str, bltx_version: &str) -> BiberVersion {
        pinned.unwrap_or_else(|| BiberVersion::from_bcf(bcf_version, bltx_version))
    }

    /// The release asked for by name (`--biber-version 2.19`), if known.
    pub fn parse(s: &str) -> Option<BiberVersion> {
        Some(match s {
            "2.16" => BiberVersion::V2_16,
            "2.17" => BiberVersion::V2_17,
            "2.19" => BiberVersion::V2_19,
            "2.20" => BiberVersion::V2_20,
            "2.21" => BiberVersion::V2_21,
            "2.24" => BiberVersion::V2_24,
            _ => return None,
        })
    }

    /// The version string biber reports.
    pub fn as_str(self) -> &'static str {
        match self {
            BiberVersion::V2_16 => "2.16",
            BiberVersion::V2_17 => "2.17",
            BiberVersion::V2_19 => "2.19",
            BiberVersion::V2_20 => "2.20",
            BiberVersion::V2_21 => "2.21",
            BiberVersion::V2_24 => "2.24",
        }
    }

    /// The .bcf format version this release requires (`$BCF_VERSION`).
    pub fn bcf_version(self) -> &'static str {
        self.behaviour().bcf_version
    }

    /// The .bbl format version written in the header (`$BBL_VERSION`).
    pub fn bbl_version(self) -> &'static str {
        self.behaviour().bbl_version
    }

    /// The release a TeX Live year ships (2020 to 2026), if Papers supports it.
    pub fn for_texlive_year(year: u32) -> Option<BiberVersion> {
        Some(match year {
            2020 => BiberVersion::V2_16,
            2021 => BiberVersion::V2_17,
            2022 | 2023 => BiberVersion::V2_19,
            2024 => BiberVersion::V2_20,
            2025 => BiberVersion::V2_21,
            2026 => BiberVersion::V2_24,
            _ => return None,
        })
    }

    /// What this release does differently: one row of [`Behaviour`] per
    /// release. Code asks `version.behaviour().<field>` and never compares
    /// versions itself.
    pub fn behaviour(self) -> &'static Behaviour {
        match self {
            BiberVersion::V2_16 => &V2_16,
            BiberVersion::V2_17 => &V2_17,
            BiberVersion::V2_19 => &V2_19,
            BiberVersion::V2_20 => &V2_20,
            BiberVersion::V2_21 => &V2_21,
            BiberVersion::V2_24 => &V2_24,
        }
    }
}

/// The behaviour differences between releases, as data. Each field is one
/// change in biber's Perl source; its documentation says what the older
/// releases do. The rows below are written newest first, each older row
/// listing only what differs from the row after it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Behaviour {
    /// `$BCF_VERSION`: the control file format version required.
    pub bcf_version: &'static str,
    /// `$BBL_VERSION`: the .bbl format version written.
    pub bbl_version: &'static str,
    /// UTF-8 data files are read through File::Slurper's `utf8_strict`
    /// layer (before 2.24): its error message ("Can't decode ill-formed
    /// UTF-8 octet sequence <..>") and its refusal of noncharacters.
    pub utf8_strict_read: bool,
    /// Field values inherited from crossref/xdata parents are shared with
    /// the parent (before 2.24): names keep their ids, so per-name
    /// uniqueness data of the parent shows in the child, and lists lose
    /// their "others" for every sharer once one entry has been output.
    /// Granular XDATA names are shared too, and re-indexed from 0 (the
    /// replaced name at `position-1`; after a splice all but the last).
    pub shared_inherited_values: bool,
    /// A per-namelist or per-name option (uniquename, uniquelist, the name
    /// templates, useprefix) stays in force for the rest of the loop it
    /// was read in (before 2.24), instead of applying to that list or name
    /// only.
    pub per_name_options_persist: bool,
    /// A field value "0" counts as missing in the string normalisers and
    /// sorting (Perl truthiness, before 2.24).
    pub zero_is_missing: bool,
    /// Legacy month names ("jan", "March") give the "legacy month field
    /// ... is not an integer" warning (before 2.24, which converts them
    /// first).
    pub warn_month_names: bool,
    /// A datalist whose sorting template is undefined gets a warning (2.24).
    pub warn_undefined_sorting_template: bool,
    /// Datalists defined twice in the .bcf are kept twice (before 2.24:
    /// `get_list` was called with named arguments and never matched).
    pub duplicate_datalists: bool,
    /// The sortinit collator uses the biber `--sortlocale` option before
    /// the sorting template's locale (2.24; before, the template's only).
    pub sortinit_uses_sortlocale: bool,
    /// Extended-format name parts record whether braces were stripped, so
    /// the .bbl puts them back (2.24; before, `parsename_x` passed no
    /// `strip`).
    pub xname_records_stripped: bool,
    /// An extended-format name part splits at the last separator, keeping
    /// spaces before it in the part's name (before 2.24); 2.24 splits at
    /// the first and trims.
    pub xname_split_last: bool,
    /// Work uniqueness (singletitle, uniquetitle, uniquebaretitle,
    /// uniquework, uniqueprimaryauthor) reads its options without a
    /// section, so per-entry options are not seen, and skips only entries
    /// whose `options` field has a bare `skipbib` (before 2.24; 2.24 skips
    /// every entry not in the bibliography).
    pub work_uniqueness_global_options: bool,
    /// Source maps before 2.24: `map_foreach` over a field the entry lacks
    /// (or has false) loops over the field name itself, `$MAPLOOP` and
    /// `$MAPUNIQ` are only replaced inside a loop with a true value, and a
    /// `map_type_source` step without `map_type_target` empties the type.
    pub legacy_sourcemap_loop: bool,
    /// LaTeX::Recode's rules and data (`recode_data.xml`).
    pub recode: crate::recode::Recode,
    /// Which entries a filtered datalist gets back after its filters.
    pub set_members_after_filter: SetMembers,
    /// Name parts in sort keys are padded to the longest part counting
    /// NFD characters (before 2.21; 2.21 pads the NFC string).
    pub sort_pad_nfd: bool,
    /// `map_foreach` looks datafield sets up without case folding (before
    /// 2.21).
    pub foreach_set_case_sensitive: bool,
    /// Every citekey of the .bcf, set definitions and repeats too, counts
    /// as seen (2.17 to 2.20), so a later citation of a dynamic set's key
    /// is dropped; 2.16 and 2.21 count citations only.
    pub seen_counts_all_keys: bool,
    /// A dynamic set takes the cite order of its first cited member
    /// (2.21).
    pub dynamic_set_member_order: bool,
    /// Work uniqueness skips related-entry clones with `skipbib` (2.21;
    /// before, they count).
    pub work_uniqueness_skips_clones: bool,
    /// Name hash templates exist (2.20): before, every name hash uses all
    /// name parts in full, list names have five parts
    /// (`nty/global//global/global`), names have no `id=` hash id and
    /// there are no `fullhashraw` fields.
    pub namehash_templates: bool,
    /// `\entry` has its fourth argument, the cite count (2.20).
    pub bbl_citecount: bool,
    /// Sets have their own `shorthand`, output and not inherited from the
    /// first member (2.20).
    pub set_shorthand: bool,
    /// Every field and list of datatype uri gets a raw copy and is
    /// escaped (2.20); before, only `url` got `urlraw` and only `urls` was
    /// escaped.
    pub uri_by_datatype: bool,
    /// Every name part of a sorting name key part is padded (2.20); before,
    /// only the last.
    pub sort_pad_every_part: bool,
    /// Annotations are inherited with crossref and XDATA fields (2.20).
    pub inherit_annotations: bool,
    /// A granular XDATA list reference copies the item at the target's
    /// position instead of the referenced one (before 2.20).
    pub xdata_list_item_at_target: bool,
    /// An XDATA entry's own references are resolved only once (2.24).
    pub xdata_resolve_once: bool,
    /// Warnings are written to the .blg in NFC (2.20; before, as stored,
    /// NFD).
    pub warn_nfc: bool,
    /// Messages about an entry name its entry type ("article entry 'key'",
    /// 2.19); before, "Entry 'key'", and an unsortable sorting item is an
    /// "Unknown field '..' found in sorting template".
    pub entrytype_in_messages: bool,
    /// A labeldate date field counts only once split into parts (before
    /// 2.19); so a `year`-only entry takes `labeldatesource` "year".
    pub labeldate_needs_datesplit: bool,
    /// Extradate tracks the fields of `extradatecontext` (2.19); before,
    /// the labelname's hash only.
    pub extradate_context: bool,
    /// `\nocite{*}` has a cite order, so keys first cited after it sort in
    /// bibliography order under `citeorder`, and keys cited together have an
    /// internal order, the sorting item `intciteorder` (2.19).
    pub allkeys_order: bool,
    /// Set parents carry their `keywords` in the .bbl (2.19).
    pub set_keywords: bool,
    /// Outer braces of a name part or list item are removed only when they
    /// enclose the whole value, balanced (2.19); before, whenever there is
    /// no `}\s*{` inside.
    pub remove_outer_balanced: bool,
    /// `parse_decode` LaTeX-decodes `@PREAMBLE`, `@COMMENT` and `@STRING`
    /// values too (before 2.19).
    pub decode_meta_entries: bool,
    /// Year divisions are the four seasons only, in `season` and
    /// `endseason` fields (before 2.17; 2.17 has 21 `yeardivision`s).
    pub season_dateparts: bool,
    /// Two year-division slips fixed in 2.24: entry cloning copies
    /// `endyeardivision` (before, the list names `yeardivision` twice), and
    /// tool output knows `winterS` (before, its table has `WinterS`).
    pub yeardivision_fixes: bool,
    /// `uniquelist=minyear` only disambiguates from lists with the same
    /// labelyear (2.17).
    pub uniquelist_minyear_same_year: bool,
    /// A granular XDATA reference without a position inserts every item
    /// of the XDATA field (2.17); before, it means position 1.
    pub xdata_splice_all: bool,
    /// Source maps have fixed matches (`map_matches`, `map_matchesi`, 2.17).
    pub map_matches: bool,
    /// Removing the last missing `related` key also removes `relatedtype`
    /// and `relatedstring` (2.20; before, an empty list was still true).
    pub related_removal_clears: bool,
    /// `citecount` is a sorting item (2.17).
    pub sort_citecount: bool,
    /// The labeltitle string of extratitle, extratitleyear and work
    /// uniqueness is the field value as Perl stringifies it (before 2.24):
    /// a name list is `Biber::Entry::Names=HASH(0x…)`, unique per list
    /// object (shared only with entries that share the value); 2.24 uses
    /// the list's full hash.
    pub labeltitle_names_by_ref: bool,
    /// Range fields before 2.24: the `_range` patterns are greedy (an end
    /// or a single value keeps trailing spaces, e.g. from `~`, and a braced
    /// value is not one item), and `rangelen` fills an abbreviated end's
    /// `0` digits from the start (`next if $n[$i]`, so `1203-10` counts
    /// 11 pages); 2.24 uses non-greedy patterns and `defined`.
    pub legacy_ranges: bool,
    /// Text::BibTeX 0.x (before 2.24): the .bib is parsed from biber's
    /// UTF-8 copy in its temporary directory, so parse messages name
    /// `<TMPDIR>/biber_tmp_XXXX/<md5 of the file name>_<pid>.utf8`
    /// ([`crate::input::tmp_copy_name`]), and names and lists are split
    /// without a location: their messages have no file, line or item
    /// (`warning: comma(s) at end of name (removing)`), and a list's items
    /// are `substring`s (`substring 2, warning: empty substring`). The
    /// warning on an entry without a key names the copy too, and one on a
    /// cited entry that is not created ends "(likely due to sourcemap)".
    pub text_bibtex_0x: bool,
    /// Only sections with output entries get a `\refsection` block in the
    /// .bbl (before 2.24), so a section whose keys are all missing loses its
    /// `\missing` lines; 2.24 writes every section with entries, aliases or
    /// missing keys.
    pub bbl_sections_need_entries: bool,
    /// BibTeX-format name checks before 2.24: a name wholly in braces at
    /// its ends (`{…}`, even `{A}, {B}`) is not checked; more than two
    /// commas anywhere (inside braces too) is too many, and `,,` is the
    /// error "is malformed (consecutive commas)"; a name without a family
    /// part is kept. 2.24 counts only top-level commas, warns on `, ,` and
    /// skips an entry with a name lacking a family part.
    pub legacy_name_checks: bool,
    /// The temporary UTF-8 copy of 2.21 is written without NFC
    /// (`slurp_switchw`), so Text::BibTeX 0.x sees the decomposed text:
    /// junk at top level counts the NFD bytes, and a message quoting the
    /// file (an undefined macro, a syntax error's token) shows the NFD
    /// bytes. 2.16 to 2.20 write the copy in NFC. Meaningful only with
    /// [`Behaviour::text_bibtex_0x`].
    pub tmp_copy_nfd: bool,
}

/// Entries a datalist gets back after its filters.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SetMembers {
    /// None (before 2.20).
    None,
    /// Every entry with an `entryset` field, sets and members, once any set
    /// passed the filters (2.20, 2.21: `first {$be->get_field('entryset')} @sets`).
    AnyEntryset,
    /// The members of the sets that passed (2.24).
    OfKeptSets,
}

/// biber 2.24 (TeX Live 2026).
pub const V2_24: Behaviour = Behaviour {
    bcf_version: "3.11",
    bbl_version: "3.3",
    utf8_strict_read: false,
    shared_inherited_values: false,
    per_name_options_persist: false,
    zero_is_missing: false,
    warn_month_names: false,
    warn_undefined_sorting_template: true,
    duplicate_datalists: false,
    sortinit_uses_sortlocale: true,
    xname_records_stripped: true,
    xname_split_last: false,
    work_uniqueness_global_options: false,
    legacy_sourcemap_loop: false,
    recode: crate::recode::Recode::V2_24,
    set_members_after_filter: SetMembers::OfKeptSets,
    sort_pad_nfd: false,
    foreach_set_case_sensitive: false,
    seen_counts_all_keys: false,
    dynamic_set_member_order: true,
    work_uniqueness_skips_clones: true,
    namehash_templates: true,
    bbl_citecount: true,
    set_shorthand: true,
    uri_by_datatype: true,
    sort_pad_every_part: true,
    inherit_annotations: true,
    xdata_list_item_at_target: false,
    xdata_resolve_once: true,
    warn_nfc: true,
    entrytype_in_messages: true,
    labeldate_needs_datesplit: false,
    extradate_context: true,
    allkeys_order: true,
    set_keywords: true,
    remove_outer_balanced: true,
    decode_meta_entries: false,
    season_dateparts: false,
    yeardivision_fixes: true,
    uniquelist_minyear_same_year: true,
    xdata_splice_all: true,
    map_matches: true,
    related_removal_clears: true,
    sort_citecount: true,
    labeltitle_names_by_ref: false,
    legacy_ranges: false,
    text_bibtex_0x: false,
    bbl_sections_need_entries: false,
    legacy_name_checks: false,
    tmp_copy_nfd: false,
};

/// biber 2.21 (TeX Live 2025).
pub const V2_21: Behaviour = Behaviour {
    utf8_strict_read: true,
    shared_inherited_values: true,
    per_name_options_persist: true,
    zero_is_missing: true,
    warn_month_names: true,
    warn_undefined_sorting_template: false,
    duplicate_datalists: true,
    sortinit_uses_sortlocale: false,
    xname_records_stripped: false,
    xname_split_last: true,
    work_uniqueness_global_options: true,
    legacy_sourcemap_loop: true,
    recode: crate::recode::Recode { data: 1, legacy_rules: true, i_acute: true },
    set_members_after_filter: SetMembers::AnyEntryset,
    xdata_resolve_once: false,
    yeardivision_fixes: false,
    labeltitle_names_by_ref: true,
    legacy_ranges: true,
    text_bibtex_0x: true,
    bbl_sections_need_entries: true,
    legacy_name_checks: true,
    tmp_copy_nfd: true,
    ..V2_24
};

/// biber 2.20 (TeX Live 2024).
pub const V2_20: Behaviour = Behaviour {
    recode: crate::recode::Recode { data: 2, ..V2_21.recode },
    sort_pad_nfd: true,
    foreach_set_case_sensitive: true,
    seen_counts_all_keys: true,
    dynamic_set_member_order: false,
    work_uniqueness_skips_clones: false,
    tmp_copy_nfd: false,
    ..V2_21
};

/// biber 2.19 (TeX Live 2022 and 2023).
pub const V2_19: Behaviour = Behaviour {
    bcf_version: "3.10",
    bbl_version: "3.2",
    recode: crate::recode::Recode { data: 3, ..V2_20.recode },
    namehash_templates: false,
    set_members_after_filter: SetMembers::None,
    bbl_citecount: false,
    set_shorthand: false,
    uri_by_datatype: false,
    sort_pad_every_part: false,
    inherit_annotations: false,
    xdata_list_item_at_target: true,
    warn_nfc: false,
    related_removal_clears: false,
    ..V2_20
};

/// biber 2.17 (TeX Live 2021).
pub const V2_17: Behaviour = Behaviour {
    bcf_version: "3.8",
    recode: crate::recode::Recode { i_acute: false, ..V2_19.recode },
    entrytype_in_messages: false,
    labeldate_needs_datesplit: true,
    extradate_context: false,
    allkeys_order: false,
    set_keywords: false,
    remove_outer_balanced: false,
    decode_meta_entries: true,
    ..V2_19
};

/// biber 2.16 (TeX Live 2020).
pub const V2_16: Behaviour = Behaviour {
    bcf_version: "3.7",
    bbl_version: "3.1",
    season_dateparts: true,
    seen_counts_all_keys: false,
    uniquelist_minyear_same_year: false,
    xdata_splice_all: false,
    map_matches: false,
    sort_citecount: false,
    ..V2_17
};
